"""Scrub provider keys from application and dependency log records."""

import logging
import re

API_KEY = re.compile(r"sk-[a-zA-Z0-9_-]+")
REDACTED = "[redacted]"


def redact(text: str) -> str:
    return API_KEY.sub(REDACTED, text)


def _scrub(value):
    """A log argument with any key removed. Values without a key are kept as
    they are, so formatters that read the arguments (uvicorn's access log
    unpacks five of them) still work."""
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, (int, float, bool, type(None))):
        return value
    text = str(value)
    return redact(text) if API_KEY.search(text) else value


class KeyFilter(logging.Filter):
    def filter(self, record):
        if isinstance(record.msg, str):
            record.msg = redact(record.msg)
        if isinstance(record.args, dict):
            record.args = {k: _scrub(v) for k, v in record.args.items()}
        elif isinstance(record.args, tuple):
            record.args = tuple(_scrub(v) for v in record.args)
        # A key can still be assembled from pieces ("sk-%s" % "abc"): then
        # keep only the formatted, redacted text.
        try:
            message = record.getMessage()
        except Exception:
            message = None
        if message is None or API_KEY.search(message):
            record.msg, record.args = redact(str(message if message is not None else record.msg)), ()
        if record.exc_info:
            record.exc_text = redact(logging.Formatter().formatException(record.exc_info))
            record.exc_info = None
        if record.exc_text:
            record.exc_text = redact(record.exc_text)
        if record.stack_info:
            record.stack_info = redact(record.stack_info)
        return True


def install_key_filter():
    previous = logging.getLogRecordFactory()
    if getattr(previous, "v4_key_filter", False):
        return
    key_filter = KeyFilter()

    def factory(*args, **kwargs):
        record = previous(*args, **kwargs)
        key_filter.filter(record)
        return record

    factory.v4_key_filter = True
    logging.setLogRecordFactory(factory)
