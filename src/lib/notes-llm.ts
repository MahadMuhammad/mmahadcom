import type { CollectionEntry } from "astro:content";
import { llms } from "fumadocs-core/source";
import { newsletter, site } from "../data/site";
import { createBlogMarkdown } from "./blog-markdown.mjs";
import { emptyNotes, getCollectionNotes, notesSource, type NotesPage } from "./notes-source";
import { getContentSourceUrl } from "./source-links";
import { withTrailingSlash } from "./url-paths";

export const llmTextHeaders = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Content-Type": "text/plain; charset=utf-8",
} as const;

export const markdownHeaders = {
  "Cache-Control": "public, max-age=0, must-revalidate",
  "Content-Type": "text/markdown; charset=utf-8",
} as const;

export function getNoteMarkdownPath(pageUrl: string): string {
  return `${pageUrl.replace(/\/$/, "")}.md`;
}

export function getNoteSourceUrl(entry: CollectionEntry<"notes">): string | undefined {
  return getContentSourceUrl(entry);
}

export function getNoteMarkdown(page: NotesPage): string {
  const canonicalUrl = new URL(withTrailingSlash(page.url), site.url).href;
  const matchingNotes = page.data.pageType === "index" ? getCollectionNotes(page, getPublishedNotes()) : undefined;
  if (matchingNotes?.length === 0) {
    return [
      `# ${page.data.title}`,
      `> ${emptyNotes.description}`,
      `Canonical: ${canonicalUrl}`,
      emptyNotes.message,
      `[Explore my open-source work](${new URL("/open-source/", site.url)}) or [subscribe to ${newsletter.name}](${newsletter.subscribeUrl}), my newsletter on Substack.\n`,
    ].join("\n\n");
  }
  let markdown: string;
  try {
    markdown = createBlogMarkdown({
      title: page.data.title,
      description: `> ${page.data.description}\n\nCanonical: ${canonicalUrl}`,
      body: page.data._raw.body ?? "",
      canonicalUrl,
      author: site.fullName,
      date: page.data.publishedAt?.toISOString().slice(0, 10),
      updatedDate: page.data.updatedAt?.toISOString().slice(0, 10),
      attribution: false,
    });
  } catch (error) {
    throw new Error(`Cannot export Notes source ${page.data._raw.id}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!matchingNotes) return markdown;
  const links = matchingNotes.map((note) => `- [${note.data.title}](${new URL(getNoteMarkdownPath(note.url), site.url)}): ${note.data.description}`);
  return `${markdown.trim()}\n\n## Notes in this collection\n\n${links.join("\n")}\n`;
}

export function getNotesIndexPages(): NotesPage[] {
  return notesSource
    .getPages()
    .filter((page) => page.data.pageType === "index")
    .toSorted((left, right) => left.url.localeCompare(right.url));
}

export function getPublishedNotes(): NotesPage[] {
  return notesSource
    .getPages()
    .filter((page) => page.data.pageType === "note")
    .toSorted((left, right) => left.url.localeCompare(right.url));
}

export function getNotesLLMsIndex(): string {
  const publishedNotes = getPublishedNotes();
  const index = llms(notesSource)
    .index()
    .replace(/\]\((\/notes[^)]*)\)/g, (_match, pageUrl: string) => `](${new URL(getNoteMarkdownPath(pageUrl), site.url)})`);

  return [
    index,
    "",
    "## Publication status",
    "",
    publishedNotes.length === 0
      ? "No notes are published yet. The links above are index pages prepared for future notes."
      : `${publishedNotes.length} ${publishedNotes.length === 1 ? "note is" : "notes are"} published; the links above include each note.`,
    "",
    "## Additional resources",
    "",
    `- [Notes content export](${new URL("/notes/llms-full.txt", site.url)}): Available note content in a single text file, with an explicit empty state when no notes are published.`,
    `- [Site-wide LLM index](${new URL("/llms.txt", site.url)}): ${site.fullName}'s portfolio, writing, events, notes, and contact information.`,
    "",
  ].join("\n");
}

export function getNotesLLMsFullText(): string {
  const publishedNotes = getPublishedNotes();

  if (publishedNotes.length === 0) {
    return "# Notes\n\nNo notes are published yet.\n";
  }

  const content = publishedNotes.map((page) => getNoteMarkdown(page).replace(/^# /, "## ")).join("\n---\n\n");
  return `# Notes\n\n${content.trim()}\n`;
}
