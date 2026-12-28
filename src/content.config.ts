// 1. Import utilities from `astro:content`
import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';

// 2. Import loader(s)
import { glob, file } from 'astro/loaders';

// 3. Define collections
const article = defineCollection({
  // Keep archived posts in src/content/article/archive without publishing them.
  loader: glob({pattern: "*.{md,mdx}", base: "./src/content/article"}),
    schema: ({ image }) => z.object({
        date: z.date(),
        image: image(),
        // Optional so a decorative cover can render an empty alt instead of a
        // generic string.
        imageAlt: z.string().optional(),
        title: z.string().optional(),
        reference: z.string().optional(),
        reference_url: z.url().optional(),
  }),
});

const books = defineCollection({
    loader: file("src/assets/books.json"),
    schema: () => z.object({
      id: z.string(),
      Title: z.string(),
      /** What was read when it wasn't the whole book, like "books I and II". */
      "Part Read": z.string().optional(),
      Author: z.string(),
      ISBN: z.string(),
      ISBN13: z.string(),
      "My Rating": z.string(),
      /** "YYYY/MM/DD", "YYYY" when the month isn't known, or empty. */
      "Date Read": z.string(),
      Bookshelves: z.string(),
      "Exclusive Shelf": z.string(),
      "My Review": z.string(),
    }),
  });

const projects = defineCollection({
    loader: glob({pattern: "**/*.{md,mdx}", base: "./src/content/projects"}),
    schema: () => z.object({
        title: z.string(),
        description: z.string(),
        tags: z.array(z.string()),
    }),
});


// 3. Export a single `collections` object to register your collection(s)
export const collections = {
    article,
    books,
    projects,
};
