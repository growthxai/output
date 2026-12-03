import { logger } from '#logger';

/**
 * Advertise a route as deprecated and point clients at its successor.
 *
 * Emits RFC 9745 `Deprecation`, RFC 8594 `Sunset`, and RFC 8288 `Link` headers
 * on every response, and logs a warning each time the route is hit so adoption
 * of the successor can be measured.
 *
 * Use the default `successor-version` relation when the successor is another
 * route of this API. Use `deprecation` (RFC 9745) when the link points to
 * documentation that explains the deprecation and its replacement.
 *
 * @param {Object} options
 * @param {string} options.successor - URL template for the successor route (e.g. '/workflow/{id}/runs/{rid}/stop'), or a docs URL when `rel` is `deprecation`.
 * @param {string} options.sunset - RFC 8594 sunset date in HTTP-date format (e.g. "Thu, 16 Jul 2026 00:00:00 GMT").
 * @param {'successor-version'|'deprecation'} [options.rel='successor-version'] - Link relation for `successor`.
 * @returns {import('express').RequestHandler}
 */
export default function deprecated( { successor, sunset, rel = 'successor-version' } ) {
  return ( req, res, next ) => {
    res.set( {
      Deprecation: 'true',
      Sunset: sunset,
      Link: `<${successor}>; rel="${rel}"`
    } );
    logger.warn( 'Deprecated route hit', { path: req.path, method: req.method, successor } );
    next();
  };
}
