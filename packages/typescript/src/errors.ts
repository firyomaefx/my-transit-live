/** Public error hierarchy. Upstream data failures use typed errors. */

export class MyTransitError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MyTransitError";
  }
}

/** The registry or a caller-supplied configuration is invalid. */
export class ConfigurationError extends MyTransitError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigurationError";
  }
}

/** A requested logical feed is not present in the registry. */
export class FeedNotFoundError extends MyTransitError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FeedNotFoundError";
  }
}

/** A realtime feed was requested for a static-only service. */
export class StaticFeedUnavailableError extends MyTransitError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StaticFeedUnavailableError";
  }
}

/** An upstream HTTP request failed or returned a non-success status. */
export class FeedFetchError extends MyTransitError {
  readonly url: string;
  readonly status_code: number | null;
  readonly statusCode: number | null;

  constructor(url: string, message: string, statusCode: number | null = null, options?: ErrorOptions) {
    super(message, options);
    this.name = "FeedFetchError";
    this.url = url;
    this.status_code = statusCode;
    this.statusCode = statusCode;
  }
}

/** A payload could not be decoded as a GTFS-Realtime FeedMessage. */
export class FeedDecodeError extends MyTransitError {
  readonly feed_id: string;
  readonly feedId: string;

  constructor(feedId: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FeedDecodeError";
    this.feed_id = feedId;
    this.feedId = feedId;
  }
}
