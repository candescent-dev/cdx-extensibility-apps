/**
 * Renders an aspect dev template (templates/<platform>/dev/aspect/<id>/) into the files an
 * aspect template package ships: the one-click metadata.json and template.json with
 * `<%= name %>` placeholders, and the extension, loader and UI files byte-for-byte.
 *
 * The Script Name stays the template's own key (chatbot, modal), so only the component name
 * changes per generated aspect.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const NAME_PLACEHOLDER = '<%= name %>';

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function applyMetadataPatch(metadata, patch = {}) {
  const copy = structuredClone(metadata);
  for (const [propName, value] of Object.entries(patch)) {
    const existing = copy.properties?.find((p) => p.propertyName === propName);
    if (existing) {
      existing.propertyValue = String(value);
      continue;
    }
    copy.properties = copy.properties ?? [];
    copy.properties.push({
      propertyName: propName,
      propertyType: 'TEXT',
      propertyLabel: propName,
      propertyValue: String(value),
      propertyValueLocale: '',
      isRichText: false,
      isLocalized: false,
      isLocked: false,
    });
  }
  return copy;
}

async function loadScaffold(platform) {
  const mod =
    platform === 'web'
      ? await import('../create-web-aspect.mjs')
      : await import('../create-aspect.mjs');
  return { listTemplates: mod.listTemplates, scaffoldAspect: mod.scaffoldAspect };
}

/**
 * @param {{ platform: 'web' | 'mobile', devDir: string }} options
 * @returns {Promise<{ files: Array<{ path: string, content: string, templated: boolean }>, defaults: object }>}
 */
export async function renderAspectTemplateFiles({ platform, devDir }) {
  const defaultsPath = join(devDir, 'one-click.defaults.json');
  if (!existsSync(defaultsPath)) {
    throw new Error(`Missing one-click.defaults.json in ${devDir}`);
  }
  const defaults = readJson(defaultsPath);
  const { listTemplates, scaffoldAspect } = await loadScaffold(platform);
  const parent = join(devDir, '..');
  const id = devDir.split(/[/\\]/).filter(Boolean).pop();
  const template = listTemplates(parent).find((t) => t.dir === devDir || t.id === id);
  if (!template) throw new Error(`No template.json found in ${devDir}`);

  const out = mkdtempSync(join(tmpdir(), 'aspect-template-'));
  try {
    const created = scaffoldAspect({
      template,
      name: template.id,
      description: defaults.description ?? template.description,
      sector: defaults.sector ?? 'RETAIL',
      answers: defaults.answers ?? {},
      targetRoot: out,
      force: true,
    });

    const metadata = applyMetadataPatch(created.metadata, defaults.metadataPatch);
    metadata.name = NAME_PLACEHOLDER;
    const schema = readJson(join(created.dir, 'template.json'));
    schema.id = NAME_PLACEHOLDER;

    const files = created.files.map((file) => {
      if (file === 'metadata.json') {
        return { path: file, content: `${JSON.stringify(metadata, null, 2)}\n`, templated: true };
      }
      if (file === 'template.json') {
        return { path: file, content: `${JSON.stringify(schema, null, 2)}\n`, templated: true };
      }
      const content = readFileSync(join(created.dir, file), 'utf8');
      if (content.includes('<%')) {
        throw new Error(`${file} contains "<%", which would be read as EJS by the generator.`);
      }
      return { path: file, content, templated: false };
    });
    return { files, defaults };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
