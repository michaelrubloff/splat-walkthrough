"""Local companion for Splat Walkthrough. Loading the plain exchange helpers needs no Blender."""


def register():
    from . import scene
    scene.register()


def unregister():
    from . import scene
    scene.unregister()
