import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { FEED_XMLNS, feedCustomData } from '../utils/feed';

// "YYYY/MM/DD" at UTC midnight; new Date() would read it in the build machine's time zone.
const readDate = (value) => {
    const [y, m, d] = value.split('/').map(Number);
    // A year alone has no day to give, and feed readers accept an item without a date.
    return m ? new Date(Date.UTC(y, m - 1, d)) : undefined;
};

// Years filled in for books read long ago would reach subscribers as new posts.
const isBackfilled = (value) => !readDate(value) && value < '2026';

export async function GET(context) {
    const books = await getCollection('books');
    return rss({
        // `<title>` field in output xml
        title: "Jacob's Readings and Impressions",
        // `<description>` field in output xml
        description: 'I rate books and sometimes write reviews on them',
        // Pull in your project "site" from the endpoint context
        // https://docs.astro.build/en/reference/api-reference/#site
        site: new URL('/books', context.site).toString(),
        // Array of `<item>`s in output xml
        // See "Generating items" section for examples using content collections and glob imports
        items: books
            .filter((post) => post.data["Date Read"] && !isBackfilled(post.data["Date Read"]))
            .sort((a, b) => b.data['Date Read'].localeCompare(a.data['Date Read']))
            .map((post) => ({
            title: [post.data.Title, post.data['Part Read']].filter(Boolean).join(', '),
            pubDate: readDate(post.data['Date Read']),
            description: [
                post.data['My Rating'] && `Rated ${post.data['My Rating']}/5.`,
                !readDate(post.data['Date Read']) && `Read in ${post.data['Date Read']}.`,
                post.data['My Review'],
            ]
                .filter(Boolean)
                .join('\n'),
            link: `/books#book-${post.data.id}`,
        })),
        xmlns: FEED_XMLNS,
        customData: feedCustomData(context),
        // A trailing slash would land after the #fragment.
        trailingSlash: false,
    });
}
