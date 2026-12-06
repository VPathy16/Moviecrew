"""The film editor's sequence: revisioned storage and its HTTP API.

A film's edit is stored as a history of revisions, never overwritten. Each
revision is a full `Sequence.to_dict()` snapshot plus the commands that
produced it, so any revision can be read back or restored on its own and
undo/redo survive a reload. A change names the revision it was made against
(`base_revision`); if another tab saved first, the change is refused with 409
and the latest sequence, instead of silently replacing that tab's work.

Storage lives in the same SQLite library as the rest of the film workflow.
"""
from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ..sequence import FrameRate, MediaInfo, Sequence, SequenceError, apply, from_legacy_cut, validate
from .film_workflow import db, get, legacy_cut_payload, session
from .proxy import MAX_RATE, MIN_RATE, proxy_frame_count

router = APIRouter()

# Oldest revisions beyond this many are pruned in the transaction that adds a new one.
MAX_REVISIONS = 500
# Request and result bounds. A request beyond them is refused with 400.
MAX_COMMANDS = 200
MAX_PRIMARY_CLIPS = 200
MAX_TAKES_PER_CLIP = 20
MAX_LANES = 16
MAX_LANE_CLIPS = 1000
MAX_REQUEST_ID = 128
MAX_LABEL = 200
# A stored revision's JSON. Real edits stay far below this; the bound keeps one
# huge string (a lane name, an id) from being copied into every later revision.
MAX_SEQUENCE_BYTES = 1_000_000

# A legacy cut is in seconds with no frame rate; it is always read at 24 fps.
LEGACY_RATE = FrameRate(24, 1)
ORIGINS = ('migration', 'commands', 'restore', 'legacy_save')
LEGACY_ORIGINS = ('migration', 'legacy_save')


@dataclass(frozen=True)
class Revision:
    revision: int
    sequence: Sequence
    created: Optional[float] = None
    origin: Optional[str] = None
    label: Optional[str] = None
    commands: list = field(default_factory=list)


# Revision 0 is the empty film nobody has edited yet. It is never stored.
EMPTY = Revision(0, Sequence())


class Conflict(Exception):
    """`base_revision` is no longer the latest. Carries the latest so the caller can rebase."""

    def __init__(self, latest: Revision):
        super().__init__(f'revision {latest.revision} is the latest')
        self.latest = latest


class RequestIdReused(Exception):
    """A request_id that already produced a revision, sent again with a different change."""


# ---- storage -----------------------------------------------------------------

def _create(conn):
    conn.execute('CREATE TABLE IF NOT EXISTS film_sequences (project TEXT NOT NULL, revision INTEGER NOT NULL, '
                 'payload TEXT NOT NULL, created REAL NOT NULL, origin TEXT NOT NULL, commands TEXT NOT NULL, '
                 'request_id TEXT, label TEXT, PRIMARY KEY (project, revision))')
    conn.execute('CREATE UNIQUE INDEX IF NOT EXISTS film_sequences_request ON film_sequences (project, request_id) '
                 'WHERE request_id IS NOT NULL')


@contextmanager
def read_connection():
    with db() as conn:
        _create(conn)
        yield conn


@contextmanager
def write_transaction():
    """One SQLite transaction that holds the database write lock from its first statement.

    BEGIN IMMEDIATE takes the lock before anything is read, so "is
    base_revision still the latest?" and the insert that depends on the
    answer cannot interleave with another writer: a second writer waits (up
    to the connection's 30 s timeout) and then reads the new latest.
    Committed when the block exits normally, rolled back on any exception.
    """
    with db() as conn:
        _create(conn)
        conn.execute('BEGIN IMMEDIATE')
        yield conn


_COLUMNS = 'revision, payload, created, origin, label, commands'


def _revision(row) -> Revision:
    revision, payload, created, origin, label, commands = row
    return Revision(revision, Sequence.from_dict(json.loads(payload)), created, origin, label, json.loads(commands))


def _fetch(conn, project, revision=None) -> Optional[Revision]:
    """One stored revision, or the latest when `revision` is None; None if there is none."""
    if revision is None:
        row = conn.execute(f'SELECT {_COLUMNS} FROM film_sequences WHERE project=? ORDER BY revision DESC LIMIT 1',
                           (project,)).fetchone()
    else:
        row = conn.execute(f'SELECT {_COLUMNS} FROM film_sequences WHERE project=? AND revision=?',
                           (project, revision)).fetchone()
    return _revision(row) if row else None


def _by_request(conn, project, request_id) -> Optional[Revision]:
    row = conn.execute(f'SELECT {_COLUMNS} FROM film_sequences WHERE project=? AND request_id=?',
                       (project, request_id)).fetchone()
    return _revision(row) if row else None


def _latest_revision(conn, project) -> int:
    return conn.execute('SELECT MAX(revision) FROM film_sequences WHERE project=?', (project,)).fetchone()[0] or 0


def append(conn, project, base_revision, sequence, origin, commands=(), request_id=None, label=None):
    """Store `sequence` as the revision after `base_revision`; returns (Revision, replayed).

    Must run inside `write_transaction()`. A `request_id` that already
    produced a revision returns that revision with replayed=True and stores
    nothing. Raises `Conflict` when `base_revision` is not the latest, and
    `RequestIdReused` when the request_id was used for a different change.
    """
    if origin not in ORIGINS:
        raise ValueError(f'unknown origin {origin!r}')
    commands = json.loads(json.dumps(list(commands)))
    if request_id is not None:
        previous = _by_request(conn, project, request_id)
        if previous is not None:
            if previous.commands != commands:
                raise RequestIdReused(request_id)
            return previous, True
    if _latest_revision(conn, project) != base_revision:
        raise Conflict(_fetch(conn, project) or EMPTY)
    revision = base_revision + 1
    created = time.time()
    try:
        conn.execute('INSERT INTO film_sequences VALUES (?,?,?,?,?,?,?,?)',
                     (project, revision, json.dumps(sequence.to_dict()), created, origin, json.dumps(commands),
                      request_id, label))
    except sqlite3.IntegrityError:
        # The backstop: if two writers ever both passed the check above, the
        # primary key lets only one of them have this revision number.
        raise Conflict(_fetch(conn, project) or EMPTY) from None
    conn.execute('DELETE FROM film_sequences WHERE project=? AND revision<=?', (project, revision - MAX_REVISIONS))
    return Revision(revision, sequence, created, origin, label, commands), False


def commit(project, base_revision, sequence, origin, commands=(), request_id=None, label=None):
    """`append` in its own transaction."""
    with write_transaction() as conn:
        return append(conn, project, base_revision, sequence, origin, commands, request_id, label)


def latest(project) -> Optional[Revision]:
    """The latest stored revision, without migrating anything; None if there is none."""
    with read_connection() as conn:
        return _fetch(conn, project)


def current(project) -> Revision:
    """The latest revision, migrating the legacy cut into revision 1 the first time.

    The legacy `film_cuts` row is only read (and given clip ids if it
    predates them, as `GET /cut` would), never changed otherwise: it stays
    the record of the original seconds. Revision 0, the empty sequence, when
    the film has neither; that is not stored.
    """
    stored = latest(project)
    if stored is not None:
        return stored
    with write_transaction() as conn:
        stored = _fetch(conn, project)  # another request may have migrated meanwhile
        if stored is not None:
            return stored
        legacy = legacy_cut_payload(conn, project)
        if legacy is None:
            return EMPTY
        try:
            sequence = from_legacy_cut(legacy, LEGACY_RATE)
        except SequenceError as exc:
            raise HTTPException(409, f'The saved edit could not be opened in the new editor: {exc}') from exc
        return append(conn, project, 0, sequence, 'migration')[0]


def legacy_losses(sequence) -> list[str]:
    """What a legacy cut cannot represent and a legacy save would therefore discard."""
    losses = []
    if sequence.rate != LEGACY_RATE:
        losses.append(f'a {sequence.rate.num}/{sequence.rate.den} frame rate')
    if sequence.lanes:
        losses.append('lanes')
    if any(len(clip.takes) > 1 for clip in sequence.primary):
        losses.append('alternative takes')
    if any(clip.gain_db != 0 for clip in sequence.primary):
        losses.append('clip volume')
    return losses


def record_legacy_save(conn, project, payload):
    """Append the sequence a legacy `PUT /cut` describes (origin `legacy_save`).

    Runs inside the caller's `write_transaction()`, which also writes the
    legacy row, so the two can never disagree. Refused with 409 if the
    latest sequence holds anything the legacy cut would discard. Nothing is
    appended when the derived sequence equals the latest one.
    """
    try:
        derived = from_legacy_cut(payload, LEGACY_RATE)
    except SequenceError as exc:
        raise HTTPException(400, str(exc)) from exc
    stored = _fetch(conn, project) or EMPTY
    losses = legacy_losses(stored.sequence)
    if losses:
        raise HTTPException(409, f"This film was changed in the new editor ({', '.join(losses)}), which this page "
                                 'cannot show. Reload the page before saving so that work is not lost.')
    if stored.revision == 0 or derived.to_dict() != stored.sequence.to_dict():
        append(conn, project, stored.revision, derived, 'legacy_save')


# ---- media -------------------------------------------------------------------

def _media_ids(sequence) -> list[str]:
    ids = [take.media_id for clip in sequence.primary for take in clip.takes]
    ids += [clip.media_id for lane in sequence.lanes for clip in lane.clips]
    return list(dict.fromkeys(ids))


def _item(project, media_id):
    try:
        return get(project, media_id)
    except HTTPException:
        return None


def media_map(project, sequence) -> dict:
    """Every media id the sequence references -> what the stored item knows, plus
    `frames` at the sequence rate (for a video, as many as its proxy has; for
    sound, its duration quantised the same way). None for an id that is not
    this film's. Read from the item record; nothing is probed."""
    rate = sequence.rate
    result = {}
    for media_id in _media_ids(sequence):
        item = _item(project, media_id)
        if item is None:
            result[media_id] = None
            continue
        duration_s = item.get('duration_s')
        entry = {'kind': item.get('kind'), 'duration_s': duration_s,
                 'frames': proxy_frame_count(duration_s, rate.num, rate.den) if duration_s else None}
        if item.get('kind') == 'audio':
            entry.update(name=item.get('name'), sample_rate=item.get('sample_rate'),
                         channels=item.get('channels'), codec=item.get('codec'), has_audio=True)
        else:
            entry.update(width=item.get('width'), height=item.get('height'))
            if 'has_audio' in item:
                entry['has_audio'] = item['has_audio']
        result[media_id] = entry
    return result


def media_problems(project, sequence) -> list[str]:
    """Why the sequence cannot be played from this film's media; empty when it can.

    Finished video and sound items both reach `validate` with their kind, and
    it decides where each may go (sound only on music, dialogue and effects
    lanes). An export item is neither.
    """
    problems, infos = [], {}
    for media_id in _media_ids(sequence):
        item = _item(project, media_id)
        if item is None:
            problems.append(f'{media_id!r} is not a video or sound file in this film')
        elif item.get('kind') not in ('video', 'audio') or item.get('status') != 'complete' or not item.get('duration_s'):
            problems.append(f'{media_id!r} is not a finished video or sound file')
        else:
            infos[media_id] = MediaInfo(float(item['duration_s']), item['kind'])
    return problems or validate(sequence, infos)


def bound_problems(sequence) -> list[str]:
    problems = []
    if not MIN_RATE <= sequence.rate.fps <= MAX_RATE:
        problems.append(f'The frame rate must be between {MIN_RATE} and {MAX_RATE} fps; '
                        f'this sequence is {sequence.rate.num}/{sequence.rate.den}')
    if len(sequence.primary) > MAX_PRIMARY_CLIPS:
        problems.append(f'A film can hold at most {MAX_PRIMARY_CLIPS} clips; this change makes {len(sequence.primary)}')
    if any(len(clip.takes) > MAX_TAKES_PER_CLIP for clip in sequence.primary):
        problems.append(f'A clip can hold at most {MAX_TAKES_PER_CLIP} takes')
    if len(sequence.lanes) > MAX_LANES:
        problems.append(f'A film can have at most {MAX_LANES} lanes; this change makes {len(sequence.lanes)}')
    lane_clips = sum(len(lane.clips) for lane in sequence.lanes)
    if lane_clips > MAX_LANE_CLIPS:
        problems.append(f'A film can hold at most {MAX_LANE_CLIPS} clips in lanes; this change makes {lane_clips}')
    # Measured as `append` stores it.
    size = len(json.dumps(sequence.to_dict()).encode())
    if size > MAX_SEQUENCE_BYTES:
        problems.append(f'This change makes the edit {size} bytes long, more than the {MAX_SEQUENCE_BYTES} '
                        'a film can store; shorten long names or ids')
    return problems


# ---- routes ------------------------------------------------------------------

class CommandsRequest(BaseModel):
    base_revision: int = Field(ge=0)
    commands: list[Any]
    request_id: Optional[str] = Field(default=None, min_length=1, max_length=MAX_REQUEST_ID)
    label: Optional[str] = Field(default=None, max_length=MAX_LABEL)


class RestoreRequest(BaseModel):
    base_revision: int = Field(ge=0)
    revision: int = Field(ge=1)
    request_id: Optional[str] = Field(default=None, min_length=1, max_length=MAX_REQUEST_ID)


def _result(project, stored: Revision):
    return {'revision': stored.revision, 'sequence': stored.sequence.to_dict(),
            'media': media_map(project, stored.sequence)}


def _conflict(latest_revision: Revision):
    return JSONResponse(status_code=409, content={
        'detail': f'This film was changed elsewhere and is now at revision {latest_revision.revision}. '
                  'Your change was not saved; apply it to the latest version and try again.',
        'revision': latest_revision.revision, 'sequence': latest_revision.sequence.to_dict()})


def _reused():
    return HTTPException(422, 'This request_id was already used for a different change')


def _change(project, base_revision, request_id, commands, origin, label, make):
    """Shared by commands and restore: replay, conflict check, build, check, append."""
    commands = json.loads(json.dumps(commands))
    if request_id is not None:
        with read_connection() as conn:
            previous = _by_request(conn, project, request_id)
        if previous is not None:
            # A retry after a lost response: answer as the first time did,
            # even though its base_revision is now stale.
            if previous.commands != commands:
                raise _reused()
            return _result(project, previous)
    base = current(project)
    if base.revision != base_revision:
        return _conflict(base)
    sequence = make(base.sequence)
    problems = bound_problems(sequence) or media_problems(project, sequence)
    if problems:
        raise HTTPException(400, '; '.join(problems))
    try:
        stored, _ = commit(project, base_revision, sequence, origin, commands, request_id, label)
    except Conflict as exc:
        return _conflict(exc.latest)
    except RequestIdReused:
        raise _reused() from None
    return _result(project, stored)


@router.get('/api/projects/{project}/sequence')
def read_sequence(project: str):
    session(project)
    return _result(project, current(project))


@router.post('/api/projects/{project}/sequence/commands')
def post_commands(project: str, req: CommandsRequest):
    session(project)
    if not req.commands:
        raise HTTPException(400, 'Send at least one command')
    if len(req.commands) > MAX_COMMANDS:
        raise HTTPException(400, f'Send at most {MAX_COMMANDS} commands at once; this request has {len(req.commands)}')

    def make(sequence):
        for number, command in enumerate(req.commands, start=1):
            try:
                sequence = apply(sequence, command)
            except SequenceError as exc:
                raise HTTPException(400, f'Command {number} of {len(req.commands)}: {exc}') from exc
        return sequence
    return _change(project, req.base_revision, req.request_id, req.commands, 'commands', req.label, make)


@router.post('/api/projects/{project}/sequence/restore')
def restore(project: str, req: RestoreRequest):
    session(project)

    def make(_latest):
        with read_connection() as conn:
            target = _fetch(conn, project, req.revision)
        if target is None:
            raise HTTPException(404, f'Revision {req.revision} does not exist or is too old to keep')
        return target.sequence
    return _change(project, req.base_revision, req.request_id, [{'op': 'restore', 'revision': req.revision}],
                   'restore', None, make)


@router.get('/api/projects/{project}/sequence/revisions')
def list_revisions(project: str, limit: int = Query(50, ge=1, le=MAX_REVISIONS),
                   before: Optional[int] = Query(None, ge=1)):
    session(project)
    current(project)  # a film's history starts with its migration
    with read_connection() as conn:
        rows = conn.execute('SELECT revision, created, origin, label, commands FROM film_sequences '
                            'WHERE project=? AND revision<? ORDER BY revision DESC LIMIT ?',
                            (project, before if before is not None else 2**62, limit)).fetchall()
    return [{'revision': revision, 'created': created, 'origin': origin, 'label': label,
             'ops': [c.get('op') for c in json.loads(commands) if isinstance(c, dict)]}
            for revision, created, origin, label, commands in rows]


@router.get('/api/projects/{project}/sequence/revisions/{revision}')
def read_revision(project: str, revision: int):
    session(project)
    current(project)
    with read_connection() as conn:
        found = _fetch(conn, project, revision)
    if found is None:
        raise HTTPException(404, f'Revision {revision} does not exist or is too old to keep')
    return {'revision': found.revision, 'sequence': found.sequence.to_dict(), 'created': found.created,
            'origin': found.origin, 'label': found.label}
