/// <reference path="../.astro/types.d.ts" />

interface Window {
    openImageZoom?: (
        src: string,
        options?: {
            srcs?: string[];
            startIndex?: number;
            previewSrc?: string;
            previewSrcs?: string[];
            alts?: string[];
            /** Per image; parts with a value render as buttons that close the viewer and call onCaptionSelect. */
            captions?: {
                label: string;
                cite?: boolean;
                note?: boolean;
                value?: unknown;
                actionLabel?: string;
            }[][];
            /** Per image: sketches and studies shown beside it. */
            prep?: { src: string; previewSrc: string; alt: string; label: string }[][];
            onCaptionSelect?: (value: unknown) => void;
            onIndexChange?: (index: number) => void;
            onClose?: () => void;
        }
    ) => void;
}