/** AlphaFold DB: predicted structures, keyed by UniProt accession. CC BY 4.0. */
import { call, makeRecord } from './common.js'

const BASE = 'https://alphafold.ebi.ac.uk/api'
const PREDICTION = 'AlphaFold model. This is a prediction, not an experimental structure.'
const URL_KEYS = {
  cif: 'cifUrl',
  bcif: 'bcifUrl',
  pdb: 'pdbUrl',
  pae_image: 'paeImageUrl',
  pae_json: 'paeDocUrl',
  plddt_json: 'plddtDocUrl',
}

function modelUrls(entry) {
  const urls = {}
  for (const [key, field] of Object.entries(URL_KEYS)) {
    if (entry[field]) urls[key] = entry[field]
  }
  return urls
}

function trustedFile(link, format) {
  try {
    const url = new URL(link)
    const name = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
    return url.protocol === 'https:'
      && url.hostname === 'alphafold.ebi.ac.uk'
      && !url.search
      && !url.hash
      && url.pathname.startsWith('/files/')
      && name.endsWith(`.${format}`)
      && /^[A-Za-z0-9][A-Za-z0-9._-]{0,299}$/.test(name)
  } catch {
    return false
  }
}

function modelSummary(entry, includeSequence) {
  const summary = {
    model_entity_id: entry.modelEntityId || null,
    entry_id: entry.entryId || null,
    uniprot_accession: entry.uniprotAccession || null,
    provider_id: entry.providerId || null,
    tool_used: entry.toolUsed || null,
    gene: entry.gene || null,
    organism: entry.organismScientificName || null,
    sequence_length: typeof entry.sequence === 'string' ? entry.sequence.length : null,
    uniprot_start: entry.uniprotStart ?? null,
    uniprot_end: entry.uniprotEnd ?? null,
    mean_plddt: entry.globalMetricValue ?? null,
    fraction_plddt: {
      very_low: entry.fractionPlddtVeryLow ?? null,
      low: entry.fractionPlddtLow ?? null,
      confident: entry.fractionPlddtConfident ?? null,
      very_high: entry.fractionPlddtVeryHigh ?? null,
    },
    model_version: entry.latestVersion ?? null,
    model_created_date: entry.modelCreatedDate || null,
    urls: modelUrls(entry),
    prediction_is_not_experiment: true,
  }
  if (includeSequence) summary.sequence = entry.sequence || null
  return summary
}

export const alphafold = {
  id: 'alphafold',
  name: 'AlphaFold DB',
  version: 2,
  baseUrl: BASE,
  hosts: ['alphafold.ebi.ac.uk'],
  auth: null,
  rateLimit: 'no published hard limit; calls are paced at about 3/s',
  limiter: { minIntervalMs: 330 },
  license: 'CC-BY-4.0',
  capabilities: ['get', 'fetch', 'coverage'],
  idHelp: 'UniProt accession, e.g. P69905',

  async _models(id, deps) {
    const url = `${BASE}/prediction/${encodeURIComponent(id)}`
    const res = await call(this, url, {}, deps)
    if (!res.ok) return res
    const models = Array.isArray(res.data) ? res.data.filter((item) => item && typeof item === 'object') : []
    if (!models.length) return { ok: false, state: 'not_found', error: `AlphaFold DB: no prediction for ${id}` }
    return { ok: true, models, endpoint: url }
  },

  normalize(entry, extras, now, endpoint) {
    const summary = modelSummary(entry, extras.includeSequence)
    return makeRecord(this, {
      id: entry.uniprotAccession || extras.requestedId,
      url: `https://alphafold.ebi.ac.uk/entry/${entry.uniprotAccession || extras.requestedId}`,
      title: `${entry.uniprotDescription || entry.uniprotAccession || extras.requestedId} (predicted)`,
      summary: PREDICTION,
      fields: {
        ...summary,
        n_models: extras.models.length,
        models: extras.models.map((item) => modelSummary(item, extras.includeSequence)),
        cif_url: entry.cifUrl || null,
        pdb_url: entry.pdbUrl || null,
      },
      endpoint,
    }, now)
  },

  async get({ id, include_sequence }, deps) {
    const found = await this._models(id, deps)
    if (!found.ok) return found
    return {
      ok: true,
      record: this.normalize(found.models[0], {
        requestedId: id,
        includeSequence: Boolean(include_sequence),
        models: found.models,
      }, deps.now, found.endpoint),
    }
  },

  async coverage({ ids }, deps) {
    const records = []
    for (const id of ids) {
      const found = await this._models(id, deps)
      if (!found.ok && found.state === 'not_found') {
        records.push({ uniprot_accession: id, has_model: false })
        continue
      }
      if (!found.ok && found.state === 'bad_request') {
        records.push({ uniprot_accession: id, has_model: false, error: 'invalid_accession' })
        continue
      }
      if (!found.ok) return found
      const first = modelSummary(found.models[0], false)
      records.push({
        uniprot_accession: id,
        has_model: true,
        n_models: found.models.length,
        model_entity_id: first.model_entity_id,
        latest_version: first.model_version,
        global_plddt: first.mean_plddt,
        sequence_length: first.sequence_length,
      })
    }
    return { ok: true, records }
  },

  async resolveFile(args, deps) {
    const id = String(args.id || '').trim()
    if (!id) return { url: '' }
    const format = args.format || 'cif'
    if (format !== 'cif' && format !== 'pdb') return { state: 'bad_request', error: 'alphafold fetch format must be cif or pdb' }
    const found = await this._models(id, deps)
    if (!found.ok) return found
    const wanted = args.model_entity_id
      ? found.models.find((item) => item.modelEntityId === args.model_entity_id)
      : found.models[0]
    if (!wanted) return { state: 'bad_request', error: 'model_entity_id is not one of this accession\'s models' }
    const link = format === 'pdb' ? wanted.pdbUrl : wanted.cifUrl
    if (!trustedFile(link, format)) return { state: 'not_supported', error: `AlphaFold DB did not provide a ${format} file on alphafold.ebi.ac.uk/files` }
    return { url: link, note: PREDICTION }
  },
}
