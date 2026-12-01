import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { articleExcerpt } from '../../utils/article';
import { artFeedItems } from '../../utils/artPiece';
import { escapeHtml, FEED_XMLNS, feedCustomData } from '../../utils/feed';
import { originalUrl } from '../../utils/originals';

const toTime = (value) => {
    if (!value) {
        return 0;
    }

    const date = value instanceof Date ? value : new Date(value);
    const ms = date.getTime();
    return Number.isNaN(ms) ? 0 : ms;
};

export async function GET(context) {
    const articles = await getCollection('article');

    // Keep blog entries identical to the existing /writing/rss.xml behavior.
    const articleItems = articles.map((article) => {
        const articleUrl = new URL(`/writing/${article.id}`, context.site).toString();
        const coverImageUrl = new URL(originalUrl(article.data.image), context.site).toString();
        const articleTitle = article.data.title ?? article.id;
        const href = escapeHtml(articleUrl);
        return {
            title: articleTitle,
            pubDate: article.data.date,
            description: articleExcerpt(article.body, 300),
            content: `<p><a href="${href}"><img src="${escapeHtml(coverImageUrl)}" alt="${escapeHtml(articleTitle)}" /></a></p><p><a href="${href}">Read article</a></p>`,
            link: `/writing/${article.id}`,
        };
    });

    const artItems = artFeedItems().map((item) => {
        const artUrl = new URL(item.link, context.site).toString();
        return { ...item, content: `<p><a href="${escapeHtml(artUrl)}">Click to view art</a></p>` };
    });

    const items = [...articleItems, ...artItems].sort((a, b) => {
        const timeDiff = toTime(b.pubDate) - toTime(a.pubDate);
        if (timeDiff !== 0) {
            return timeDiff;
        }
        return a.title.localeCompare(b.title);
    });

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
