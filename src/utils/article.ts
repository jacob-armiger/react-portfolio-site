import { getCollection } from "astro:content";
import { escapeHtml } from "./feed";
import { originalUrl } from "./originals";

/**
 * Plain text of an article body. Shared by the card teaser and the article page so
 * their reading times agree.
 */
export function articleText(body: string | undefined): string {
    return (body ?? "")
        .replace(/^import\s.+$/gm, "")
        .replace(/^export\s.+$/gm, "")
        .replace(/<ImageCarousel[\s\S]*?\/>/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        // Markers that open a line (rules, headings, quotes, bullets), then inline emphasis.
        // Hyphens inside the text stay.
        .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, " ")
        .replace(/^\s*(?:(?:#{1,6}|[-+*])\s+|>\s?)+/gm, " ")
        .replace(/[\`*_]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function readingMinutes(text: string): number {
    return Math.max(1, Math.round((text ? text.split(" ").length : 0) / 220));
}

/** First `max` characters of the article text, cut back to a word boundary. */
export function articleExcerpt(body: string | undefined, max = 155): string {
    const text = articleText(body);
    if (text.length <= max) return text;
    const cut = text.slice(0, max - 1);
    return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:.]+$/, "")}…`;
}

/** Items for the blog and combined feeds, newest first. */
export async function articleFeedItems(site: URL | undefined) {
    const articles = await getCollection("article");
    return articles
        .sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
        .map(({ id, body, data }) => {
            const title = data.title ?? id;
            const link = `/writing/${id}`;
            const href = escapeHtml(new URL(link, site).toString());
            const cover = escapeHtml(new URL(originalUrl(data.image), site).toString());
            return {
                title,
                pubDate: data.date,
                description: articleExcerpt(body, 300),
                content: `<p><a href="${href}"><img src="${cover}" alt="${escapeHtml(title)}" /></a></p><p><a href="${href}">Read article</a></p>`,
                link,
            };
        });
}
