"""The MCP server (`moviecrew.mcp_server`) over HTTP, on the studio itself.

    POST /mcp     one JSON-RPC message (or a batch) in, JSON out

This is the Model Context Protocol's HTTP transport in its plainest form:
every request is answered directly with JSON, there are no sessions and no
server-sent stream, so `GET /mcp` is refused. The tools are the same ones the
stdio server offers, and they reach the studio the same way, through its own
HTTP API on the address this process is listening on.
"""

from __future__ import annotations

import os
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Body, Request
from fastapi.responses import JSONResponse, Response

from .. import mcp_server

router = APIRouter()


def _loopback(request: Request) -> str:
    """Where this process listens, for the tools' own calls back into the API."""
    override = os.environ.get(mcp_server.URL_ENV)
    if override:
        return override
    host, port = request.scope.get('server') or ('127.0.0.1', 8000)
    if host in ('0.0.0.0', '::', ''):
        host = '127.0.0.1'
    return f'http://{"[" + host + "]" if ":" in host else host}:{port}'


def _server(request: Request) -> mcp_server.Server:
    public = str(request.base_url).rstrip('/')  # what links handed to the agent should start with
    studio = mcp_server.Studio(public, mcp_server.http_transport(_loopback(request)))
    return mcp_server.Server(mcp_server.Tools(studio, mcp_server.Budget.from_env()))


@router.post('/mcp')
def mcp(request: Request, message: Any = Body(None)):
    # A page on another site must not be able to drive the studio through a
    # visitor's browser: a browser always says where a request came from.
    origin = request.headers.get('origin')
    if origin and urlsplit(origin).netloc != request.headers.get('host'):
        return JSONResponse({'jsonrpc': '2.0', 'id': None, 'error': {'code': -32600, 'message': 'Requests from other sites are not accepted'}}, status_code=403)
    server = _server(request)
    if isinstance(message, list):
        answers = [answer for answer in map(server.handle, message) if answer is not None]
        return JSONResponse(answers) if answers else Response(status_code=202)
    answer = server.handle(message)
    return JSONResponse(answer) if answer is not None else Response(status_code=202)


@router.get('/mcp')
def mcp_stream():
    return Response(status_code=405, headers={'Allow': 'POST'})
