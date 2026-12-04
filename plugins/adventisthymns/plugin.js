/**
 * Adventist Hymns Plugin for REVELation
 * Scrapes hymn slides from adventisthymns.com and inserts them as Markdown
 */

const { app } = require('electron');
const path = require('path');
const { resolvePresentationDir, resolvePresentationFile } = require(path.join(__dirname, '..', '..', 'lib', 'pathSafety'));
const fs = require('fs');
const {
  fetchHymnMarkdown,
  fetchPublicDomainLyrics,
  buildMarkdownFromLyrics,
  getHymnIndex
} = require('./service');

function appendSlidesMarkdown(presentationsDir, slug, mdFile, slidesMarkdown) {
  const mdPath = resolvePresentationFile(presentationsDir, slug, mdFile);
  if (!fs.existsSync(mdPath)) throw new Error(`Markdown not found: ${mdPath}`);
  fs.appendFileSync(mdPath, '\n\n' + slidesMarkdown + '\n');
}

function getHymnIndexCachePath() {
  return path.join(app.getPath('userData'), 'cache', 'adventisthymns-hymnindex.json');
}

const adventisthymnsPlugin = {
  name: 'adventisthymns',
  clientHookJS: 'client.js',
  priority: 82,
  exposeToBrowser: true, // required for client.js to find it

  register(AppContext) {
    AppContext.log('[adventisthymns-plugin] Registered adventisthymns plugin.');

    // Define plugin API callable from renderer
    this.api = {
      openDialog: async (_event, params = {}) => {
        // A child of the window that asked (the builder), so closing it returns there.
        AppContext.openDialogWindow({
          event: _event,
          plugin: 'adventisthymns',
          page: 'hymnsearch.html',
          query: { params: JSON.stringify(params) },
          width: 860,
          height: 820
        });
      },

      async getHymnIndex() {
        const hymnIndex = await getHymnIndex({
          cachePath: getHymnIndexCachePath(),
          logger: AppContext
        });
        return {
          hymnIndex
        };
      },

      async fetchPublicLyrics(_event, options = {}) {
        const number = options.number;
        AppContext.log(`[adventisthymns] Fetching public-domain lyrics for hymn ${number}`);
        return fetchPublicDomainLyrics({
          number,
          logger: AppContext
        });
      },

      async fetchHymnPreview(_event, options = {}) {
        const number = options.number;
        const baseUrl = `https://adventisthymns.com/en/1985/lyrics/${number}`;
        const hymnIndex = await getHymnIndex({
          cachePath: getHymnIndexCachePath(),
          logger: AppContext
        });

        return fetchHymnMarkdown({
          number,
          logger: AppContext,
          hymnIndex,
          baseUrl
        });
      },

      // --- Fetch hymn slides from AdventistHymns.com and return Markdown ---
      async fetchHymnSlides(_event, options) {
        const number = options.number;
        const slug = options.slug;
        const mdFile = options.mdFile;
        AppContext.log(`[adventisthymns] Fetching hymn ${number} from AdventistHymns.com`);
        const baseUrl = `https://adventisthymns.com/en/1985/lyrics/${number}`;
        const hymnIndex = await getHymnIndex({
          cachePath: getHymnIndexCachePath(),
          logger: AppContext
        });

        try {
          const { markdown } = await fetchHymnMarkdown({
            number,
            logger: AppContext,
            hymnIndex,
            baseUrl
          });
          const md = markdown;
          if(mdFile) {
            appendSlidesMarkdown(AppContext.config.presentationsDir, slug, mdFile, md);
            AppContext.log(`[adventisthymns] Appended hymn ${number} to ${mdFile}`);
          }
          return md;
        } catch (err) {
          AppContext.error(`[adventisthymns] Fetch failed: ${err.message}`);
          throw err;
        }
      },

      async buildLyricsMarkdown(_event, options = {}) {
        return buildMarkdownFromLyrics(options);
      },

      async insertHymnMarkdown(_event, options = {}) {
        const { slug, mdFile, markdown } = options;
        if (!slug || !mdFile) {
          throw new Error('A presentation target is required.');
        }
        if (!String(markdown || '').trim()) {
          throw new Error('No hymn markdown was provided.');
        }

        appendSlidesMarkdown(AppContext.config.presentationsDir, slug, mdFile, markdown);
        AppContext.log(`[adventisthymns] Appended prepared hymn markdown to ${mdFile}`);
        return { success: true };
      },

    };
  },
};

module.exports = adventisthymnsPlugin;
