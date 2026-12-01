import type { APIRoute, GetStaticPaths, ImageMetadata } from "astro";
import { getCollection } from "astro:content";
import { ART_SHARE_PIECE } from "../../config/art";
import { findArtPiece } from "../../utils/artPiece";
import { mattedCard } from "../../utils/shareCard";

export const getStaticPaths = (async () => {
    const articles = await getCollection("article");
    return [
        { params: { key: "art" }, props: { image: findArtPiece(ART_SHARE_PIECE).image } },
        ...articles.map((article) => ({
            params: { key: `writing-${article.id}` },
            props: { image: article.data.image },
        })),
    ];
}) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
    const body = await mattedCard((props as { image: ImageMetadata }).image);
    return new Response(new Uint8Array(body), { headers: { "Content-Type": "image/jpeg" } });
};
