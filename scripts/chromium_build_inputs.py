"""Identify patch inputs that affect Chromium's generated build graph."""

TIMEZONE_SOURCE = 'third_party/blink/renderer/core/timezone/timezone_controller.cc'
GEOLOCATION_SOURCE = 'content/browser/web_contents/web_contents_impl.cc'


def graph_inputs(patch):
    # Ninja already tracks these translation units and their dependencies.
    inputs = dict(patch, files=dict(patch['files']))
    for key, source in (('timezonePatchSha256', TIMEZONE_SOURCE),
                        ('geolocationPatchSha256', GEOLOCATION_SOURCE)):
        if inputs.get(key) and source in inputs['files']:
            del inputs[key]
            del inputs['files'][source]
    return inputs
