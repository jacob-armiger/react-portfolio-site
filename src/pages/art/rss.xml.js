import rss from '@astrojs/rss';
import { artFeedItems } from '../../utils/artPiece';
import { FEED_XMLNS, feedCustomData } from '../../utils/feed';

export async function GET(context) {
    return rss({
        // `<title>` field in output xml
        title: "Jacob's Art",
        // `<description>` field in output xml
        description: 'All kinds of Art made by Jacob',
        // Pull in your project "site" from the endpoint context
        // https://docs.astro.build/en/reference/api-reference/#site
        site: context.site,
        // Array of `<item>`s in output xml
        items: artFeedItems(),
        xmlns: FEED_XMLNS,
        customData: feedCustomData(context),
        // Item links use a `?piece=` query string; a trailing slash would get
        // appended after the query string and corrupt it, so disable it here.
        trailingSlash: false,
    });
}
