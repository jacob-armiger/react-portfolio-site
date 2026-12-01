/** art.json as the studio writes it: 4-space indent, short string lists kept on one line. */
export function formatArtJson(data: unknown) {
    const json = JSON.stringify(data, null, 4).replace(
        /\[\n\s+("[^"\n]*"(?:,\n\s+"[^"\n]*")*)\n\s+\]/g,
        (list, items: string) => {
            const inline = `[${items.split(/,\n\s+/).join(", ")}]`;
            return inline.length <= 60 ? inline : list;
        },
    );
    return `${json}\n`;
}
