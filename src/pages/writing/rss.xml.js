import rss from '@astrojs/rss';
import { articleFeedItems } from '../../utils/article';
import { FEED_XMLNS, feedCustomData } from '../../utils/feed';

export async function GET(context) {
    return rss({
        title: 'JacobLDraws Blog',
        description: 'Writing from JacobLDraws on art and related topics',
        site: new URL('/writing', context.site).toString(),
        items: await articleFeedItems(context.site),
        xmlns: FEED_XMLNS,
        customData: feedCustomData(context),
        trailingSlash: false,
    });
}
