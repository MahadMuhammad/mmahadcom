import type { CollectionEntry } from "astro:content";
import { getCollection } from "astro:content";
import { structure, type StructuredData } from "fumadocs-core/mdx-plugins";
import { loader, type StaticSource } from "fumadocs-core/source";
import { getNotesRelativePath } from "./notes-slug";

type NoteData = CollectionEntry<"notes">["data"] & {
  _raw: CollectionEntry<"notes">;
  structuredData: StructuredData;
};

export const notesSource = loader({
  source: await createNotesSource(),
  baseUrl: "/notes",
});

export type NotesPage = ReturnType<typeof notesSource.getPages>[number];

export const emptyNotes = {
  description: "I’ll share explanations and reference notes here.",
  message: "No notes are published in this collection yet.",
};

export function getCollectionNotes(page: NotesPage, publishedNotes: NotesPage[]) {
  return publishedNotes.filter((note) => {
    if (page.data.indexType === "courses") return note.data.kind === "course" || Boolean(note.data.course);
    if (page.data.indexType === "topics") return note.data.kind === "topic" || Boolean(note.data.topic);
    if (page.data.indexType === "tags") return note.data.tags.length > 0;
    return true;
  });
}

async function createNotesSource() {
  const source: StaticSource<{
    metaData: CollectionEntry<"notesMeta">["data"];
    pageData: NoteData;
  }> = {
    files: [],
  };

  for (const note of await getCollection("notes")) {
    if (note.data.draft) continue;

    source.files.push({
      type: "page",
      path: getNotesRelativePath(note),
      data: {
        ...note.data,
        _raw: note,
        structuredData: structure(note.body ?? ""),
      },
    });
  }

  for (const meta of await getCollection("notesMeta")) {
    source.files.push({
      type: "meta",
      path: getNotesRelativePath(meta),
      data: meta.data,
    });
  }

  return source;
}
