"""Public error hierarchy. Upstream data failures use typed errors."""


class MyTransitError(Exception):
    """Base class for all library-specific failures."""


class ConfigurationError(MyTransitError):
    """The registry or a caller-supplied configuration is invalid."""


class FeedNotFoundError(MyTransitError):
    """A requested logical feed is not present in the registry."""


class StaticFeedUnavailableError(MyTransitError):
    """A realtime feed was requested for a static-only service."""


class FeedFetchError(MyTransitError):
    """An upstream HTTP request failed or returned a non-success status."""

    def __init__(self, url: str, message: str, status_code: int | None = None) -> None:
        self.url = url
        self.status_code = status_code
        super().__init__(message)


class FeedDecodeError(MyTransitError):
    """A payload could not be decoded as a GTFS-Realtime FeedMessage."""

    def __init__(self, feed_id: str, message: str) -> None:
        self.feed_id = feed_id
        super().__init__(message)
