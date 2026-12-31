import { createFromSource, type AdvancedIndex } from "fumadocs-core/search/server";
import { structure } from "fumadocs-core/mdx-plugins";
import { emptyNotes, getCollectionNotes, notesSource } from "../../../lib/notes-source";
import { withTrailingSlash } from "../../../lib/url-paths";

const published = notesSource.getPages().filter((page) => page.data.pageType === "note");
const search = createFromSource(notesSource, {
  buildIndex: async (page): Promise<AdvancedIndex> => {
    const empty = page.data.pageType === "index" && !getCollectionNotes(page, published).length;
    return {
      title: page.data.title,
      description: empty ? emptyNotes.description : page.data.description,
      url: withTrailingSlash(page.url),
      id: page.url,
      structuredData: empty ? structure(emptyNotes.message) : page.data.structuredData,
      tag: page.data.tags,
    };
  },
});

export const GET = () => search.staticGET();
