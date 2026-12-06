/** PubChem: compounds via PUG REST. Keyless; NCBI data, no copyright claim. */
import { call, makeRecord } from './common.js'

const BASE = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug'
const VIEW = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug_view'
const PROPS = 'MolecularFormula,MolecularWeight,SMILES,ConnectivitySMILES,InChI,InChIKey,IUPACName,Title,XLogP,ExactMass,TPSA,Charge,HBondDonorCount,HBondAcceptorCount,RotatableBondCount,HeavyAtomCount'
const NAMESPACES = new Set(['name', 'smiles', 'inchikey', 'cid'])

function addUnique(list, value) {
  const text = String(value || '').trim()
  if (text && !list.includes(text) && list.length < 12) list.push(text)
}

function findHeading(sections, heading) {
  for (const section of sections || []) {
    if (section?.TOCHeading === heading) return section
    const nested = findHeading(section?.Section || [], heading)
    if (nested) return nested
  }
  return null
}

export const pubchem = {
  id: 'pubchem',
  name: 'PubChem',
  version: 2,
  baseUrl: BASE,
  hosts: ['pubchem.ncbi.nlm.nih.gov'],
  auth: null,
  rateLimit: 'PubChem asks for at most 5 requests per second; calls are paced at about 4/s',
  limiter: { minIntervalMs: 250 },
  license: 'public-domain-NCBI (individual depositor data may carry its own terms)',
  capabilities: ['search', 'get', 'resolve'],
  idHelp: 'PubChem CID, e.g. 2244',

  normalize(p, now, query = null, endpoint = BASE) {
    return makeRecord(this, {
      id: p.CID,
      url: `https://pubchem.ncbi.nlm.nih.gov/compound/${p.CID}`,
      title: p.Title || p.IUPACName,
      fields: {
        formula: p.MolecularFormula || null,
        molecular_weight: p.MolecularWeight != null ? Number(p.MolecularWeight) : null,
        exact_mass: p.ExactMass != null ? Number(p.ExactMass) : null,
        smiles: p.SMILES ?? p.CanonicalSMILES ?? p.ConnectivitySMILES ?? null,
        connectivity_smiles: p.ConnectivitySMILES || null,
        inchi: p.InChI || null,
        inchikey: p.InChIKey || null,
        iupac_name: p.IUPACName || null,
        xlogp: p.XLogP != null ? Number(p.XLogP) : null,
        tpsa: p.TPSA != null ? Number(p.TPSA) : null,
        charge: p.Charge != null ? Number(p.Charge) : null,
        hbond_donor_count: p.HBondDonorCount ?? null,
        hbond_acceptor_count: p.HBondAcceptorCount ?? null,
        rotatable_bond_count: p.RotatableBondCount ?? null,
        heavy_atom_count: p.HeavyAtomCount ?? null,
      },
      endpoint,
      query,
    }, now)
  },

  async _properties(cids, deps, query) {
    const url = `${BASE}/compound/cid/${cids.join(',')}/property/${PROPS}/JSON`
    const res = await call(this, url, {}, deps)
    if (!res.ok) return res
    const rows = res.data?.PropertyTable?.Properties || []
    return { ok: true, records: rows.map((row) => this.normalize(row, deps.now, query, url)) }
  },

  async search(args, deps) {
    const query = args.query
    const limit = args.limit
    if (args.similarity_threshold != null && args.similarity_threshold !== '') return this.similarity(args, deps)
    const namespace = String(args.namespace || 'name').toLowerCase()
    if (!NAMESPACES.has(namespace)) return { ok: false, state: 'bad_request', error: 'pubchem namespace must be name, smiles, inchikey, or cid' }
    const url = `${BASE}/compound/${namespace}/${encodeURIComponent(query)}/cids/JSON`
    const res = await call(this, url, {}, deps)
    if (!res.ok) return res.state === 'not_found' ? { ok: true, records: [], total: 0 } : res
    const all = res.data?.IdentifierList?.CID || []
    const cids = all.slice(0, limit)
    if (!cids.length) return { ok: true, records: [], total: 0 }
    const detail = await this._properties(cids, deps, query)
    if (!detail.ok) return detail
    return { ...detail, total: all.length, note: all.length > cids.length ? `PubChem returned ${all.length} CIDs; this page keeps ${cids.length}.` : null }
  },

  async similarity(args, deps) {
    const smiles = String(args.query || '').trim()
    if (!smiles) return { ok: false, state: 'bad_request', error: 'similarity search needs a SMILES query' }
    const threshold = Number(args.similarity_threshold)
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 100) {
      return { ok: false, state: 'bad_request', error: 'similarity_threshold is a PubChem percentage from 1 to 100, not a fraction' }
    }
    const limit = Math.min(args.limit, 25)
    const url = `${BASE}/compound/fastsimilarity_2d/smiles/cids/JSON?Threshold=${threshold}&MaxRecords=${limit}`
    const res = await call(this, url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ smiles }).toString(),
    }, deps)
    if (!res.ok) return res.state === 'not_found' ? { ok: true, records: [], total: 0 } : res
    const cids = res.data?.IdentifierList?.CID || []
    if (!cids.length) return { ok: true, records: [], total: 0, note: 'PubChem 2D similarity returned no CIDs. This is not proof the structure is absent, and it is not a chem_toolkit fingerprint.' }
    const detail = await this._properties(cids.slice(0, 10), deps, smiles)
    if (!detail.ok) return detail
    return {
      ...detail,
      total: null,
      note: `PubChem 2D Tanimoto threshold ${threshold} percent. PubChem does not return a score or a total. ${cids.length >= limit ? 'The CID list filled the cap. ' : ''}Property rows cover the first ${detail.records.length} hit(s). This is not a chem_toolkit Morgan fingerprint.`,
    }
  },

  async get(args, deps) {
    const id = String(args.id)
    if (!/^\d+$/.test(id)) return { ok: false, state: 'bad_request', error: `not a PubChem CID: ${id}` }
    const part = args.part || 'entry'
    if (part === 'bioassay') return this.bioassay(id, deps)
    if (part === 'safety') return this.safety(id, deps)
    if (part !== 'entry') return { ok: false, state: 'bad_request', error: 'pubchem part must be entry, bioassay, or safety' }
    const detail = await this._properties([id], deps, null)
    if (!detail.ok) return detail
    const only = detail.records[0]
    if (!only || (!only.title && !only.fields.formula && !only.fields.inchikey)) {
      return { ok: false, state: 'not_found', error: `PubChem: CID ${id} not found` }
    }
    if (args.include_synonyms) {
      const syn = await call(this, `${BASE}/compound/cid/${id}/synonyms/JSON`, {}, deps)
      const names = syn.ok ? (syn.data?.InformationList?.Information?.[0]?.Synonym || []) : []
      only.fields.synonyms = names.slice(0, 12)
      only.fields.n_synonyms = names.length
    }
    return { ok: true, record: only }
  },

  async bioassay(id, deps) {
    const res = await call(this, `${BASE}/compound/cid/${id}/assaysummary/JSON`, {}, deps)
    if (!res.ok) return res.state === 'not_found' ? { ok: true, part: 'bioassay', payload: { cid: id, n_rows_total: 0, rows: [] } } : res
    const table = res.data?.Table || {}
    const columns = table.Columns?.Column || []
    const rawRows = Array.isArray(table.Row) ? table.Row : []
    const rows = rawRows.map((row) => {
      const cells = row.Cell || []
      const item = {}
      columns.forEach((name, index) => { item[name] = cells[index] ?? null })
      return {
        aid: item.AID || item.aid || null,
        outcome: item['Activity Outcome'] || item.ActivityOutcome || null,
        name: item['BioAssay Name'] || item['Assay Name'] || null,
      }
    }).filter((row) => row.aid || row.outcome || row.name)
    return {
      ok: true,
      part: 'bioassay',
      payload: {
        cid: id,
        n_rows_total: rows.length,
        rows: rows.slice(0, 15),
        truncated: rows.length > 15,
        note: 'These are PubChem bioassay summary rows. An outcome is PubChem\'s label for that assay, not a potency measured here.',
      },
    }
  },

  async safety(id, deps) {
    const url = `${VIEW}/data/compound/${id}/JSON?heading=${encodeURIComponent('GHS Classification')}`
    const res = await call(this, url, {}, deps)
    if (!res.ok) return res.state === 'not_found' ? { ok: true, part: 'safety', payload: { cid: id, found: false, ghs: null } } : res
    const record = res.data?.Record || {}
    const section = findHeading(record.Section || [], 'GHS Classification')
    if (!section) return { ok: true, part: 'safety', payload: { cid: id, found: false, ghs: null, note: 'No GHS section in this PubChem record is not proof the substance has no hazard classification.' } }
    const buckets = { signals: [], pictograms: [], hazard_statements: [], precautionary_statement_codes: [], notes: [] }
    for (const info of section.Information || []) {
      const strings = info.Value?.StringWithMarkup || []
      if (info.Name === 'Signal') strings.forEach((item) => addUnique(buckets.signals, item.String))
      else if (info.Name === 'Pictogram(s)') strings.forEach((item) => (item.Markup || []).forEach((mark) => addUnique(buckets.pictograms, mark.Extra)))
      else if (info.Name === 'GHS Hazard Statements') strings.forEach((item) => addUnique(buckets.hazard_statements, item.String))
      else if (info.Name === 'Precautionary Statement Codes') strings.forEach((item) => addUnique(buckets.precautionary_statement_codes, item.String))
      else if (info.Name === 'Note') strings.forEach((item) => addUnique(buckets.notes, item.String))
    }
    return {
      ok: true,
      part: 'safety',
      payload: {
        cid: id,
        found: true,
        ghs: { record_title: record.RecordTitle || null, ...buckets, n_source_references: (record.Reference || []).length },
        note: 'GHS text is what PubChem aggregated from its sources. A missing section is not proof of no hazard.',
      },
    }
  },

  async resolve({ id, to }, deps) {
    if (to !== 'inchikey') return { ok: false, state: 'not_supported', error: `pubchem cannot resolve to ${to}` }
    const got = await this.get({ id }, deps)
    if (!got.ok) return got
    return { ok: true, ids: got.record.fields.inchikey ? [got.record.fields.inchikey] : [], note: 'InChIKey from the PubChem compound record' }
  },
}
