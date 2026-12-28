import rss from '@astrojs/rss';
import { articleFeedItems } from '../../utils/article';
import { artFeedItems } from '../../utils/artPiece';
import { escapeHtml, FEED_XMLNS, feedCustomData } from '../../utils/feed';

export async function GET(context) {
    const artItems = artFeedItems().map((item) => {
        const artUrl = new URL(item.link, context.site).toString();
        return { ...item, content: `<p><a href="${escapeHtml(artUrl)}">Click to view art</a></p>` };
    });

    const items = [...(await articleFeedItems(context.site)), ...artItems].sort(
        (a, b) => b.pubDate - a.pubDate || a.title.localeCompare(b.title),
    );

    return rss({
        title: 'JacobLDraws Blog and Art Feed',
        description: 'Writing and art updates from JacobLDraws',
        site: context.site,
        items,
        xmlns: FEED_XMLNS,
        customData: feedCustomData(context),
        // Art item links use a `?piece=` query string; a trailing slash would get
        // appended after the query string and corrupt it, so disable it here.
        trailingSlash: false,
    });
}
