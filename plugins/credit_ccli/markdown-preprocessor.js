// plugins/credit_ccli/markdown-preprocessor.js  (browser ES module, also copied for offline export)
// Pure functions: parseYamlBlock() (also used by the builder's credits dialog) and
// preprocessMarkdown() expands `:ccli:` and `:credits:` blocks and sets
// attribution macros. All user-supplied fields go through escapeHTML(); the source URL is
// only linked when it starts with http(s).
function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function leadingSpaces(value) {
  const match = String(value || '').match(/^ */);
  return match ? match[0].length : 0;
}

function formatCreditsBlock(rawCredits = {}) {
  const credits = rawCredits && typeof rawCredits === 'object' ? rawCredits : {};
  const words = String(credits.words || '').trim();
  const music = String(credits.music || '').trim();
  const title = String(credits.title || '').trim();
  const year = String(credits.year || '').trim();
  const copyrightHolder = String(credits.copyright || '').trim();
  const ccliSong = String(credits.cclisong || '').trim();
  const license = String(credits.license || '').trim().toLowerCase();
  const source = String(credits.source || '').trim();
  const sourceUrl = String(credits.sourceurl || '').trim();
  const isPublicDomain = license === 'public';

  const lines = [];
  const sameAuthor = words && music && words.toLowerCase() === music.toLowerCase();

  if (sameAuthor) {
    if (title) {
      lines.push(`&quot;${escapeHTML(title)}&quot; ${tr('words and music by')} ${escapeHTML(words)}`);
    } else {
      lines.push(`${tr('Words and music by')} ${escapeHTML(words)}`);
    }
  } else {
    if (words) {
      const yearSuffix = year && isPublicDomain ? ` (${escapeHTML(year)})` : '';
      lines.push(`${tr('Words by')} ${escapeHTML(words)}${yearSuffix}`);
    }
    if (music) {
      lines.push(`${tr('Music by')} ${escapeHTML(music)}`);
    }
  }

  const hasCopyrightLine = !isPublicDomain && !!(year || copyrightHolder);
  if (hasCopyrightLine) {
    const yearPart = year ? ` ${escapeHTML(year)}` : '';
    const holderPart = copyrightHolder ? ` ${tr('by')} ${escapeHTML(copyrightHolder)}` : '';
    lines.push(`&copy;${yearPart}${holderPart}`.trim());
  }

  if (isPublicDomain) {
    lines.push(tr('Public Domain'));
  } else if (license === 'ccli') {
    if (ccliSong) {
      lines.push(`${tr('CCLI Song #')} ${escapeHTML(ccliSong)}`);
    }
    lines.push(`:ccli:`);
  }

  if (source) {
    const safeSource = escapeHTML(source);
    const safeHref = escapeHTML(sourceUrl);
    if (/^https?:\/\//i.test(sourceUrl)) {
      lines.push(`<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${tr('Source:')} ${safeSource}</a>`);
    } else {
      lines.push(`${tr('Source:')} ${safeSource}`);
    }
  }

  const copyrightParts = [];
  if (!isPublicDomain && year) copyrightParts.push(escapeHTML(year));
  if (!isPublicDomain && copyrightHolder) {
    if (year) {
      copyrightParts.push(`${tr('by')} ${escapeHTML(copyrightHolder)}`);
    } else {
      copyrightParts.push(escapeHTML(copyrightHolder));
    }
  }

  const attrib = credits.attrib;
  const wantAttrib = attrib === true || attrib === 'yes' || attrib === 'true' || attrib === 1 || attrib === '1';

  let stickyAttrib = '';
  if (wantAttrib && copyrightParts.length) {
    stickyAttrib = `© ${copyrightParts.join(' ')}`;
    if (license === 'ccli') {
      stickyAttrib += ` (CCLI)`;
    }
  }

  if (!lines.length) {
    return { cite: '', stickyAttrib };
  }

  return {
    cite: `<cite class="attrib"${usageDataAttributes(license, { ccliSong, title, words, music, copyrightHolder, year })}>\n${lines.join('<br />\n')}\n</cite>`,
    stickyAttrib
  };
}

// data-ccli-* attributes read by usage-tracker.js to log which CCLI songs were shown.
// Only for `license: ccli`; a block without `cclisong` still gets data-ccli-license so the
// report can flag songs that are missing their CCLI number.
function usageDataAttributes(license, fields) {
  if (license !== 'ccli') return '';
  const attrs = [['license', 'ccli']];
  if (/^\d{1,10}$/.test(fields.ccliSong)) attrs.push(['song', fields.ccliSong]);
  if (fields.title) attrs.push(['title', fields.title]);
  if (fields.words) attrs.push(['words', fields.words]);
  if (fields.music) attrs.push(['music', fields.music]);
  if (fields.copyrightHolder) attrs.push(['copyright', fields.copyrightHolder]);
  if (fields.year) attrs.push(['year', fields.year]);
  // ':' is encoded so the final `:ccli:` token pass below can never match inside an attribute.
  return attrs.map(([name, value]) => ` data-ccli-${name}="${escapeHTML(value).replace(/:/g, '&#58;')}"`).join('');
}

export function parseYamlBlock(lines, startIndex, markerName, parseYAML) {
  const markerLine = lines[startIndex];
  const markerMatch = markerLine.match(new RegExp(`^(\\s*):${markerName}:\\s*$`));
  if (!markerMatch) return null;

  const baseIndent = leadingSpaces(markerMatch[1]);
  let i = startIndex + 1;
  const blockLines = [];

  while (i < lines.length) {
    const current = lines[i];
    if (current.trim() === '') {
      blockLines.push(current);
      i += 1;
      continue;
    }
    if (leadingSpaces(current) <= baseIndent) break;
    blockLines.push(current);
    i += 1;
  }

  const nonEmpty = blockLines.filter((line) => line.trim() !== '');
  if (!nonEmpty.length) {
    return { parsed: null, nextIndex: i, blockLines };
  }

  const dedent = Math.min(...nonEmpty.map((line) => leadingSpaces(line)));
  const yamlText = blockLines
    .map((line) => (line.trim() === '' ? '' : line.slice(dedent)))
    .join('\n');

  try {
    return { parsed: parseYAML(yamlText), nextIndex: i, blockLines };
  } catch (err) {
    console.warn(`[credit_ccli] Failed to parse :${markerName}: YAML block:`, err);
    return { parsed: undefined, nextIndex: i, blockLines };
  }
}

function getConfiguredCcliStreamingNumber(pluginContext, appConfig) {
  const fromPluginConfig = String(pluginContext?.config?.streamingLicenseNumber || '').trim();
  if (fromPluginConfig) return fromPluginConfig;

  const fromAppPluginConfig = String(appConfig?.pluginConfigs?.credit_ccli?.streamingLicenseNumber || '').trim();
  if (fromAppPluginConfig) return fromAppPluginConfig;

  if (typeof window !== 'undefined' && !window.electronAPI) {
    try {
      const fromBrowserStorage = String(
        window.localStorage?.getItem('revelation.credit_ccli.browserStreamingLicenseNumber') || ''
      ).trim();
      if (fromBrowserStorage) return fromBrowserStorage;
    } catch (err) {
      console.warn('[credit_ccli] Failed to read browser-stored CCLI streaming number:', err);
    }
  }

  return '';
}

function getConfiguredCcliNumber(pluginContext, appConfig) {
  const fromPluginConfig = String(pluginContext?.config?.licenseNumber || '').trim();
  if (fromPluginConfig) return fromPluginConfig;

  const fromAppPluginConfig = String(appConfig?.pluginConfigs?.credit_ccli?.licenseNumber || '').trim();
  if (fromAppPluginConfig) return fromAppPluginConfig;

  // `?ccli=` is forwarded by the host via getPresentationUrlParams (client.js / plugin.js).
  if (typeof window !== 'undefined') {
    try {
      const fromUrl = String(new URLSearchParams(window.location.search).get('ccli') || '').trim();
      if (fromUrl) return fromUrl;
    } catch {
      // No usable location (e.g. a test harness); fall through.
    }
  }

  if (typeof window !== 'undefined' && !window.electronAPI) {
    try {
      const fromBrowserStorage = String(
        window.localStorage?.getItem('revelation.credit_ccli.browserLicenseNumber') || ''
      ).trim();
      if (fromBrowserStorage) return fromBrowserStorage;
    } catch (err) {
      console.warn('[credit_ccli] Failed to read browser-stored CCLI number:', err);
    }
  }

  return tr('{Please set in settings}');
}

export function preprocessMarkdown(markdown, context = {}) {
  const parseYAML = typeof context.parseYAML === 'function' ? context.parseYAML : null;
  const source = String(markdown || '');

  const ccliLicenseNumber = getConfiguredCcliNumber(this?.context, context?.appConfig);
  let transformed = source.replace(/:ccli:/gi, ccliLicenseNumber);

  if (!parseYAML) {
    return transformed;
  }

  const lines = transformed.split('\n');
  const out = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!/^\s*:credits:\s*$/.test(line)) {
      out.push(line);
      i += 1;
      continue;
    }

    const creditsBlock = parseYamlBlock(lines, i, 'credits', parseYAML);
    if (!creditsBlock) {
      out.push(line);
      i += 1;
      continue;
    }

    if (creditsBlock.parsed === undefined || creditsBlock.parsed === null) {
      out.push(line);
      for (const blockLine of creditsBlock.blockLines || []) {
        out.push(blockLine);
      }
      i = creditsBlock.nextIndex;
      continue;
    }

    const rendered = formatCreditsBlock(creditsBlock.parsed);
    if (rendered.cite) {
      out.push(rendered.cite);
    }
    if (rendered.stickyAttrib) {
      out.push(`{{ATTRIB:${rendered.stickyAttrib}}}`);
    }
    // Preserve trailing blank lines from the original block so slide separators
    // and surrounding markdown spacing remain stable after transformation.
    const trailingBlankCount = (() => {
      const linesInBlock = Array.isArray(creditsBlock.blockLines) ? creditsBlock.blockLines : [];
      let count = 0;
      for (let idx = linesInBlock.length - 1; idx >= 0; idx -= 1) {
        if (String(linesInBlock[idx] || '').trim() !== '') break;
        count += 1;
      }
      return count;
    })();
    for (let j = 0; j < trailingBlankCount; j += 1) {
      out.push('');
    }
    i = creditsBlock.nextIndex;
  }

  // Run replacement again so plugin-generated markup (for example :credits: output)
  // also resolves :ccli: tokens.

  let ccliinfo = tr('Used by permission.') + '<br />\n' + tr('CCLI Church Copyright License No:') + ' ' + ccliLicenseNumber;
  const ccliStreamingNumber = getConfiguredCcliStreamingNumber(this?.context, context?.appConfig);
  if (ccliStreamingNumber) {
    ccliinfo += `<br />\n${tr('CCLI Streaming License No:')} ${ccliStreamingNumber}`;
  }

  return out.join('\n').replace(/:ccli:/gi, ccliinfo);
}
