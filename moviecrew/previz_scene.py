"""Build and render a previz shot inside Blender. Runs only under Blender.

    Blender -b --factory-startup --python previz_scene.py -- job.json

`moviecrew.previz` writes the job file and runs this; nothing else in the
package imports it (it needs `bpy`), so `moviecrew` stays importable without
Blender. It deliberately imports nothing from `moviecrew` either: everything
it needs arrives as numbers in the job, so it runs the same whether or not the
package is on Blender's path.

The job (see `moviecrew.previz.previz_job`) holds the output size, frame
rate, frame range, the camera keyframes of a `CameraBlocking` and the path to
write the MP4 to. From an empty scene this builds:

* a ground plane checkered in two greys, one-metre squares, so camera travel
  reads against it;
* a stand-in figure about 1.7 m tall at the origin facing -Y, built from
  boxes and a sphere so its sides are unmistakable: a yellow face plate on the
  front of the head, a magenta plate on the back of the torso, the figure's
  left arm (on +X) red and its right arm (on -X) blue, and green feet so
  the bottom of the figure is as visible as its top;
* light: the Workbench engine's studio lighting with cast shadows from a
  fixed key direction, over a plain pale-blue sky backdrop;
* a camera keyed exactly as the add-on's `bridge.apply_blocking` keys one
  (location, rotation and lens at each keyframe, Blender's default
  interpolation), then rendered to H.264 MP4 with no audio.

Workbench, not EEVEE or Cycles: previz needs legible shapes and exact,
saturated marker colours, not realistic light. Workbench draws flat material
colours with simple shading, needs no shader compilation and renders a frame
at 480p in milliseconds.
"""

import json
import math
import os
import sys

import bmesh
import bpy

JOB_VERSION = 1

# Linear RGB. Saturated hues for the markers, near-neutral greys elsewhere,
# so a marker is identifiable from its hue alone after lighting and encoding.
COLOURS = {
    "ground_light": (0.42, 0.42, 0.42),
    "ground_dark": (0.22, 0.22, 0.22),
    "body": (0.55, 0.53, 0.5),
    "legs": (0.12, 0.12, 0.13),
    "head": (0.7, 0.68, 0.65),
    "face": (1.0, 0.8, 0.0),
    "back": (0.9, 0.0, 0.9),
    "left_arm": (0.9, 0.02, 0.02),
    "right_arm": (0.02, 0.12, 0.95),
    "feet": (0.05, 0.75, 0.1),
}
# A pale sky blue: lighter and less saturated than anything in the set.
BACKDROP = (0.55, 0.68, 0.85)

GROUND_HALF_SIZE_M = 40
FIGURE_HEIGHT_M = 1.7


def _read_job(argv):
    if "--" not in argv or len(argv) <= argv.index("--") + 1:
        raise SystemExit("usage: Blender -b --python previz_scene.py -- job.json")
    with open(argv[argv.index("--") + 1], encoding="utf-8") as handle:
        job = json.load(handle)
    if job.get("version") != JOB_VERSION:
        raise ValueError(f"unsupported previz job version {job.get('version')!r}")
    return job


def _number(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError(f"non-finite number in previz job: {value!r}")
    return number


def _empty_scene():
    scene = bpy.context.scene
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for data in (bpy.data.meshes, bpy.data.materials, bpy.data.cameras, bpy.data.lights):
        for block in list(data):
            data.remove(block)
    return scene


def _material(name):
    material = bpy.data.materials.new(name)
    material.diffuse_color = (*COLOURS[name], 1.0)
    return material


def _mesh_object(scene, name, build, materials):
    """An object whose mesh `build(bm)` fills; `materials` in slot order."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    build(bm)
    bm.to_mesh(mesh)
    bm.free()
    for material in materials:
        mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj


def _box(size, centre):
    """A box builder: `size` (x, y, z) in metres, centred on `centre`."""
    def build(bm):
        result = bmesh.ops.create_cube(bm, size=1.0)
        for vert in result["verts"]:
            vert.co.x = vert.co.x * size[0] + centre[0]
            vert.co.y = vert.co.y * size[1] + centre[1]
            vert.co.z = vert.co.z * size[2] + centre[2]
    return build


def _sphere(radius, centre):
    def build(bm):
        result = bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=12, radius=radius)
        for vert in result["verts"]:
            vert.co.x += centre[0]
            vert.co.y += centre[1]
            vert.co.z += centre[2]
        for face in bm.faces:
            face.smooth = True
    return build


def _ground(bm):
    """A square of one-metre tiles; material 0 and 1 alternate like a checkerboard."""
    n = GROUND_HALF_SIZE_M
    for i in range(-n, n):
        for j in range(-n, n):
            verts = [bm.verts.new((x, y, 0.0)) for x, y in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))]
            face = bm.faces.new(verts)
            face.material_index = (i + j) % 2


def _build_set(scene):
    mats = {name: _material(name) for name in COLOURS}
    _mesh_object(scene, "Ground", _ground, [mats["ground_light"], mats["ground_dark"]])

    # The figure faces -Y; its own left is +X. Heights add up to 1.7 m.
    parts = (
        ("LegLeft", _box((0.15, 0.17, 0.86), (0.1, 0.0, 0.43)), "legs"),
        ("LegRight", _box((0.15, 0.17, 0.86), (-0.1, 0.0, 0.43)), "legs"),
        ("FootLeft", _box((0.16, 0.27, 0.08), (0.1, -0.04, 0.04)), "feet"),
        ("FootRight", _box((0.16, 0.27, 0.08), (-0.1, -0.04, 0.04)), "feet"),
        ("Torso", _box((0.42, 0.24, 0.6), (0.0, 0.0, 1.16)), "body"),
        ("Head", _sphere(0.13, (0.0, 0.0, FIGURE_HEIGHT_M - 0.13)), "head"),
        ("FacePlate", _box((0.17, 0.05, 0.11), (0.0, -0.12, FIGURE_HEIGHT_M - 0.13)), "face"),
        ("BackPlate", _box((0.32, 0.03, 0.36), (0.0, 0.13, 1.2)), "back"),
        ("ArmLeft", _box((0.11, 0.13, 0.62), (0.29, 0.0, 1.14)), "left_arm"),
        ("ArmRight", _box((0.11, 0.13, 0.62), (-0.29, 0.0, 1.14)), "right_arm"),
    )
    for name, build, colour in parts:
        _mesh_object(scene, name, build, [mats[colour]])


def _light(scene):
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "MATERIAL"
    shading.show_shadows = True
    shading.shadow_intensity = 0.45
    shading.show_cavity = False
    shading.show_specular_highlight = False
    # Key light from front-left, above: it reads the same from every azimuth.
    scene.display.light_direction = (0.45, -0.55, 0.7)
    scene.world.color = BACKDROP


def _camera(scene, job):
    data = bpy.data.cameras.new("PrevizCamera")
    data.clip_start = 0.05
    data.clip_end = 1000.0
    camera = bpy.data.objects.new("PrevizCamera", data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.rotation_mode = "XYZ"

    # The same keying as the add-on's bridge.apply_blocking.
    scene.frame_start = int(job["frame_start"])
    scene.frame_end = int(job["frame_end"])
    for keyframe in job["keyframes"]:
        frame = int(keyframe["frame"])
        camera.location = [_number(v) for v in keyframe["location"]]
        camera.rotation_euler = [_number(v) for v in keyframe["rotation_euler"]]
        data.lens = _number(keyframe["focal_length_mm"])
        camera.keyframe_insert("location", frame=frame)
        camera.keyframe_insert("rotation_euler", frame=frame)
        data.keyframe_insert("lens", frame=frame)
    scene.frame_set(scene.frame_start)
    return camera


def _render_settings(scene, job, prefix):
    render = scene.render
    render.engine = "BLENDER_WORKBENCH"
    render.resolution_x = int(job["width"])
    render.resolution_y = int(job["height"])
    render.resolution_percentage = 100
    render.fps = int(job["fps"])
    render.fps_base = 1.0
    render.film_transparent = False
    scene.display.render_aa = "5"
    # Standard keeps marker colours as authored; AgX would desaturate them.
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"

    settings = render.image_settings
    # Blender 5 chooses between image and video first; 4.x has no such switch.
    if hasattr(settings, "media_type"):
        settings.media_type = "VIDEO"
    settings.file_format = "FFMPEG"
    settings.color_mode = "RGB"
    ffmpeg = render.ffmpeg
    ffmpeg.format = "MPEG4"
    ffmpeg.codec = "H264"
    ffmpeg.constant_rate_factor = "HIGH"
    ffmpeg.ffmpeg_preset = "REALTIME"
    ffmpeg.gopsize = int(job["fps"])
    ffmpeg.audio_codec = "NONE"
    render.filepath = prefix


def main(argv):
    job = _read_job(argv)
    output = os.path.abspath(job["output_path"])
    directory = os.path.dirname(output)
    stem = "." + os.path.basename(output) + ".render"

    scene = _empty_scene()
    _build_set(scene)
    _light(scene)
    _camera(scene, job)
    _render_settings(scene, job, os.path.join(directory, stem))

    bpy.ops.render.render(animation=True)

    # Blender decorates a movie's name with its frame range; claim whatever it
    # wrote under the prefix rather than predicting the decoration.
    written = [
        os.path.join(directory, name)
        for name in os.listdir(directory)
        if name.startswith(stem) and name.endswith(".mp4")
    ]
    if len(written) != 1 or not os.path.getsize(written[0]):
        raise RuntimeError(f"Blender wrote {len(written)} movie files, expected one")
    os.replace(written[0], output)


if __name__ == "__main__":
    main(sys.argv)
