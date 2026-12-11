"""Scrub provider keys from application and dependency log records."""

import logging
import re

API_KEY = re.compile(r"sk-[a-zA-Z0-9_-]+")
REDACTED = "[redacted]"


def redact(text: str) -> str:
    return API_KEY.sub(REDACTED, text)


class KeyFilter(logging.Filter):
    def filter(self, record):
        record.msg, record.args = redact(record.getMessage()), ()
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
