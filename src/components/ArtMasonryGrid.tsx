import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ART_PROJECTS } from '../config/art'
import type { ArtCaptionPart, ArtFilterOption, ArtGridEntry } from '../utils/artPiece'

type ArtFilter = NonNullable<ArtCaptionPart['value']>;

const SELECTED = 'selected';
const ALL = 'all';
const PROJECTS = ART_PROJECTS.key;
const PIECE_PARAM = 'piece';
const GLANCEABLE = 8;
const SUBJECT_PARAM = 'subject';

// Selected Work owns the bare /art URL.
const VIEWS: ArtFilterOption[] = [
    { key: SELECTED, slug: '', label: 'Selected Work' },
    { key: ALL, slug: 'all', label: 'All' },
];

const inView = (img: ArtGridEntry, view: string) =>
    view === SELECTED
        ? img.selected !== null
        : view === PROJECTS
          ? img.project
          : view === ALL || img.medium === view;

const filterArt = (entries: ArtGridEntry[], view: string, subject: string | null) => {
    const list = entries.filter((img) => inView(img, view) && (!subject || img.subjects.includes(subject)));
    return view === SELECTED
        ? list.sort((a, b) => a.selected! - b.selected!)
        : list.sort((a, b) => b.date.localeCompare(a.date));
};

const replaceUrl = (params: URLSearchParams, hash: string) => {
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${hash}`);
};

const setPieceParam = (slug: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (slug) {
        params.set(PIECE_PARAM, slug);
    } else {
        params.delete(PIECE_PARAM);
    }
    replaceUrl(params, window.location.hash);
};

// imageZoom.js loads as its own module script; poll until window.openImageZoom exists.
const waitForZoomReady = (cb: () => void, attempts = 20) => {
    if (typeof window.openImageZoom === 'function') {
        cb();
        return;
    }
    if (attempts <= 0) return;
    window.setTimeout(() => waitForZoomReady(cb, attempts - 1), 100);
};

// Negative margin cancels the padding so the tap target grows without moving the row.
const FILTER_TEXT = 'shrink-0 whitespace-nowrap -my-1.5 py-1.5 text-left font-serif text-[0.6875rem] leading-none tracking-normal hover:text-inherit sm:text-xs sm:tracking-wide';

// --art-row in rem at each breakpoint; keep in step with the grid's classes below.
const ROW_HEIGHTS: [string, number][] = [['(min-width: 1024px) ', 24], ['(min-width: 640px) ', 20], ['(min-width: 400px) ', 14], ['', 12]];

/** How wide a tile shows: its share of the row height, plus the usual stretch to fill the row. */
const tileSizes = (ratio: number) =>
    ROW_HEIGHTS.map(([media, rem]) => `${media}min(100vw, ${(ratio * rem * 1.25).toFixed(1)}rem)`).join(', ');

export default function ArtMasonryGrid({
    artEntries,
    media,
    subjects,
    projects,
}: {
    artEntries: ArtGridEntry[];
    media: ArtFilterOption[];
    subjects: ArtFilterOption[];
    projects: ArtFilterOption;
}) {
    const [view, setView] = useState(SELECTED);
    const [subject, setSubject] = useState<string | null>(null);
    const [urlRead, setUrlRead] = useState(false);
    const navRef = useRef<HTMLElement>(null);
    const focusFilterAfterRender = useRef(false);

    const hasProjects = useMemo(() => artEntries.some((img) => img.project), [artEntries]);
    const views = useMemo(
        () => [...VIEWS, ...media, ...(hasProjects ? [projects] : [])],
        [media, projects, hasProjects],
    );
    const visible = useMemo(() => filterArt(artEntries, view, subject), [artEntries, view, subject]);
    // A category only earns a place when it narrows the view: one every piece has would
    // change nothing. A view small enough to take in at a glance gets no row at all.
    const subjectCounts = useMemo(() => {
        if (view === PROJECTS) return [];
        const inCurrentView = artEntries.filter((img) => inView(img, view));
        const options = subjects
            .map((option) => ({ option, count: inCurrentView.filter((img) => img.subjects.includes(option.key)).length }))
            .filter(({ option, count }) => option.key === subject || (count > 0 && count < inCurrentView.length));
        const useful = subject !== null || (options.length >= 2 && inCurrentView.length > GLANCEABLE);
        return useful ? options : [];
    }, [artEntries, view, subjects, subject]);

    // A subject with nothing in the chosen view would leave an empty grid, so it drops;
    // Illustration & Commissions has no category row, so none carries into it.
    const keptSubject = (nextView: string, nextSubject: string | null) =>
        nextSubject &&
        nextView !== PROJECTS &&
        artEntries.some((img) => inView(img, nextView) && img.subjects.includes(nextSubject))
            ? nextSubject
            : null;

    const choose = (nextView: string, nextSubject: string | null) => {
        setView(nextView);
        setSubject(keptSubject(nextView, nextSubject));
    };

    const showFilter = (filter: ArtFilter) => {
        const nextView = filter.medium ?? ALL;
        const nextSubject = keptSubject(nextView, filter.subject ?? null);
        // The sync effect only runs on a change, and it's what clears this flag.
        focusFilterAfterRender.current = nextView !== view || nextSubject !== subject;
        choose(nextView, nextSubject);
    };

    const openPieceAt = (list: ArtGridEntry[], index: number) => {
        setPieceParam(list[index].slug);
        window.openImageZoom?.({
            srcs: list.map((piece) => piece.originalSrc),
            previewSrcs: list.map((piece) => piece.src),
            mediumSrcs: list.map((piece) => piece.mediumSrc),
            alts: list.map((piece) => piece.alt),
            captions: list.map((piece) => piece.caption),
            prep: list.map((piece) => piece.prep),
            onCaptionSelect: (value) => showFilter(value as ArtFilter),
            startIndex: index,
            onIndexChange: (i) => setPieceParam(list[i]?.slug ?? null),
            onClose: () => setPieceParam(null),
        });
    };

    const viewFromHash = () => {
        const hash = window.location.hash.slice(1);
        return views.find((v) => v.slug === hash)?.key ?? SELECTED;
    };

    // Declared before the URL-sync effect so the URL is read before it is rewritten.
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        let nextView = viewFromHash();
        let nextSubject = subjects.find((s) => s.slug === params.get(SUBJECT_PARAM))?.key ?? null;

        const piece = artEntries.find((img) => img.slug === params.get(PIECE_PARAM));
        if (piece) {
            // Feed links carry no view: they open in Selected Work when the piece is in it, else its medium.
            if (!inView(piece, nextView)) nextView = piece.medium;
            if (nextSubject && !piece.subjects.includes(nextSubject)) nextSubject = null;
        }

        nextSubject = keptSubject(nextView, nextSubject);
        setView(nextView);
        setSubject(nextSubject);
        setUrlRead(true);

        if (piece) {
            const list = filterArt(artEntries, nextView, nextSubject);
            const startIndex = list.indexOf(piece);
            if (startIndex !== -1) waitForZoomReady(() => openPieceAt(list, startIndex));
        }
        // Mount only: reads the URL the page was opened with.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // The page's inline script hides the grid until the view in the link has rendered.
    useEffect(() => {
        if (urlRead) document.documentElement.classList.remove('art-view-pending');
    }, [urlRead]);

    useEffect(() => {
        const onHashChange = () => {
            // Other in-page links, like "Skip to content", aren't views.
            const hash = window.location.hash.slice(1);
            if (hash && !views.some((v) => v.slug === hash)) return;
            const nextView = viewFromHash();
            setView(nextView);
            setSubject((current) => keptSubject(nextView, current));
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [views]);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const subjectSlug = subjects.find((s) => s.key === subject)?.slug;
        if (subjectSlug) {
            params.set(SUBJECT_PARAM, subjectSlug);
        } else {
            params.delete(SUBJECT_PARAM);
        }
        const viewSlug = views.find((v) => v.key === view)?.slug;
        replaceUrl(params, viewSlug ? `#${viewSlug}` : '');

        if (focusFilterAfterRender.current) {
            focusFilterAfterRender.current = false;
            const selector = subject ? '[aria-pressed="true"]' : '[aria-current="true"]';
            navRef.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
            window.scrollTo({ top: 0 });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, subject]);

    return (
        <div data-art-grid className="flex flex-col gap-4 lg:contents">
            {/* Filter nav */}
            <nav ref={navRef} aria-label="Art filters" className="site-inset flex flex-col gap-y-3 lg:col-start-2">
                <ScrollRow activeKey={view}>
                    {views.map((v) => (
                        <a
                            key={v.key}
                            href={`#${v.slug}`}
                            aria-current={view === v.key ? 'true' : undefined}
                            onClick={(e) => {
                                e.preventDefault();
                                choose(v.key, subject);
                            }}
                            className={`${FILTER_TEXT} ${v.key === PROJECTS ? 'border-l border-rule-strong pl-3' : ''} ${
                                view === v.key ? 'font-semibold underline underline-offset-2' : 'text-ink-muted'
                            }`}
                        >
                            {v.label}
                        </a>
                    ))}
                </ScrollRow>
                {subjectCounts.length > 0 && (
                    <ScrollRow activeKey={subject} label="Categories">
                        {subjectCounts.map(({ option, count }) => {
                            const pressed = subject === option.key;
                            return (
                                <button
                                    key={option.key}
                                    type="button"
                                    aria-pressed={pressed}
                                    onClick={() => choose(view, pressed ? null : option.key)}
                                    className={`${FILTER_TEXT} cursor-pointer ${pressed ? 'font-semibold' : 'text-ink-muted'}`}
                                >
                                    <span className={pressed ? 'underline underline-offset-2' : undefined}>{option.label}</span>
                                    <span aria-hidden="true" className="ml-[0.3em] font-normal tabular-nums text-ink-muted">
                                        {pressed ? '×' : count}
                                    </span>
                                </button>
                            );
                        })}
                    </ScrollRow>
                )}
            </nav>

            {/* Grid */}
            <div className="min-w-0 lg:col-span-2 lg:row-start-2">
                {/* Justified rows: each tile grows in proportion to its aspect ratio, so a
                    full row fills the width at one shared height without cropping. The
                    ::after filler keeps the last row from stretching. Sized in CSS, not
                    from window.innerWidth, so the grid renders on the server. */}
                <div className="flex flex-wrap gap-[2px] [--art-row:12rem] after:flex-[999_1_var(--art-row)] after:content-[''] min-[400px]:gap-[5px] min-[400px]:[--art-row:14rem] sm:[--art-row:20rem] lg:[--art-row:24rem]">
                    {visible.map((img, i) => {
                        const ratio = img.width / img.height;
                        return (
                            <div
                                key={img.slug}
                                className="max-w-full"
                                style={{ aspectRatio: `${img.width} / ${img.height}`, flexGrow: ratio, flexBasis: `calc(${ratio} * var(--art-row))` }}
                            >
                                <button
                                    type="button"
                                    aria-haspopup="dialog"
                                    className="group block h-full w-full cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
                                    onClick={(e) => {
                                        // The img keeps .zoomable for hover preloading; stop imageZoom.js's
                                        // document click handler from opening a second modal for it.
                                        e.stopPropagation();
                                        openPieceAt(visible, i);
                                    }}
                                >
                                    <img
                                        src={img.src}
                                        srcSet={`${img.src} 560w, ${img.mediumSrc} 1120w${img.wideSrc ? `, ${img.wideSrc} 1680w` : ''}`}
                                        sizes={tileSizes(ratio)}
                                        alt={img.alt}
                                        className="zoomable block h-full w-full transition-[filter] duration-300 dark:brightness-(--thumb-dim) dark:group-hover:brightness-100 dark:group-focus-visible:brightness-100"
                                        // Roughly the first screen of the grid; the rest wait for scroll.
                                        loading={i < 8 ? 'eager' : 'lazy'}
                                        width={img.width}
                                        height={img.height}
                                        data-zoom-src={img.originalSrc}
                                    />
                                </button>
                            </div>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}

/** One row of filters that scrolls instead of wrapping, keeping the chosen one in view. */
function ScrollRow({ activeKey, label, children }: { activeKey: string | null; label?: string; children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null);
    const [more, setMore] = useState({ left: false, right: false });

    const update = () => {
        const row = ref.current;
        if (!row) return;
        const left = row.scrollLeft > 1;
        const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
        setMore((current) => (current.left === left && current.right === right ? current : { left, right }));
    };
    const updateRef = useRef(update);
    updateRef.current = update;

    // The row's own box never resizes when its options change, so every render re-measures.
    useEffect(() => updateRef.current());

    useEffect(() => {
        const row = ref.current!;
        const onChange = () => updateRef.current();
        row.addEventListener('scroll', onChange, { passive: true });
        const observer = new ResizeObserver(onChange);
        observer.observe(row);
        return () => {
            row.removeEventListener('scroll', onChange);
            observer.disconnect();
        };
    }, []);

    useEffect(() => {
        const reveal = () => {
            const row = ref.current;
            const active = row?.querySelector<HTMLElement>('[aria-current="true"], [aria-pressed="true"]');
            if (!row || !active) return;
            const margin = parseFloat(getComputedStyle(row).scrollPaddingLeft) || 0;
            const start = active.offsetLeft - margin;
            const end = active.offsetLeft + active.offsetWidth + margin - row.clientWidth;
            if (row.scrollLeft > start) row.scrollTo({ left: start });
            else if (row.scrollLeft < end) row.scrollTo({ left: end });
            updateRef.current();
        };
        reveal();
        // Measured again once the web font lands, since it widens the labels.
        document.fonts.ready.then(reveal);
    }, [activeKey]);

    const fade = '2rem';
    const mask = `linear-gradient(to right, ${more.left ? `transparent, black ${fade}` : 'black'}, ${
        more.right ? `black calc(100% - ${fade}), transparent` : 'black'
    })`;
    return (
        <div
            ref={ref}
            role={label ? 'group' : undefined}
            aria-label={label}
            // Keyboard focus would otherwise leave an option under the fade.
            onFocus={(e) => e.target.scrollIntoView({ inline: 'nearest', block: 'nearest' })}
            // Padding and the matching negative margins keep the links' enlarged tap
            // targets from being clipped by the scroll box.
            className="relative -mx-(--site-gutter) -my-1.5 flex scroll-px-[calc(var(--site-gutter)+2rem)] flex-nowrap gap-x-3 overflow-x-auto px-(--site-gutter) py-1.5 [scrollbar-width:none] lg:mx-0 lg:scroll-px-0 lg:px-0 [&::-webkit-scrollbar]:hidden"
            style={more.left || more.right ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        >
            {children}
        </div>
    );
}
