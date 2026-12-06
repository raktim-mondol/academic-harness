/** RCSB PDB: experimental structures. Keyless; metadata is CC0. */
import { call, makeRecord } from './common.js'

const DATA = 'https://data.rcsb.org'
const SEARCH = 'https://search.rcsb.org/rcsbsearch/v2/query'
const METHODS = new Set([
  'ELECTRON CRYSTALLOGRAPHY', 'ELECTRON MICROSCOPY', 'EPR', 'FIBER DIFFRACTION',
  'FLUORESCENCE TRANSFER', 'INFRARED SPECTROSCOPY', 'NEUTRON DIFFRACTION',
  'POWDER DIFFRACTION', 'SOLID-STATE NMR', 'SOLUTION NMR', 'SOLUTION SCATTERING',
  'THEORETICAL MODEL', 'X-RAY DIFFRACTION',
])
const MAX_PARTS = 25

const ENTRY_QUERY = `query($ids:[String!]!){entries(entry_ids:$ids){rcsb_id struct{title}
  exptl{method}
  rcsb_entry_info{resolution_combined polymer_entity_count polymer_entity_count_protein polymer_entity_count_DNA polymer_entity_count_RNA nonpolymer_entity_count branched_entity_count deposited_atom_count molecular_weight assembly_count structure_determination_methodology polymer_composition nonpolymer_bound_components}
  rcsb_accession_info{deposit_date initial_release_date revision_date status_code}
  rcsb_primary_citation{title rcsb_journal_abbrev year rcsb_authors pdbx_database_id_PubMed pdbx_database_id_DOI}
  rcsb_entry_container_identifiers{polymer_entity_ids non_polymer_entity_ids}}}`

function day(value) {
  return typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : null
}

function pdbId(id) {
  const clean = String(id || '').trim().toUpperCase()
  if (!/^[0-9][A-Z0-9]{3}$/.test(clean)) return { error: `not a PDB id: ${id}` }
  return { id: clean }
}

function flag(value) {
  return value === true || value === 'true'
}

function textNode(attribute, operator, value) {
  return { type: 'terminal', service: 'text', parameters: { attribute, operator, value } }
}

function searchQuery(args) {
  const nodes = []
  if (args.query) nodes.push({ type: 'terminal', service: 'full_text', parameters: { value: args.query } })
  if (args.organism) nodes.push(textNode('rcsb_entity_source_organism.taxonomy_lineage.name', 'exact_match', args.organism))
  if (args.taxonomy_id != null && args.taxonomy_id !== '') {
    const tax = Number(args.taxonomy_id)
    if (!Number.isInteger(tax) || tax < 1) return { error: 'taxonomy_id must be a positive integer' }
    nodes.push(textNode('rcsb_entity_source_organism.ncbi_taxonomy_id', 'equals', tax))
  }
  if (args.uniprot_accession) {
    const base = 'rcsb_polymer_entity_container_identifiers.reference_sequence_identifiers.'
    nodes.push(textNode(`${base}database_accession`, 'exact_match', args.uniprot_accession))
    nodes.push(textNode(`${base}database_name`, 'exact_match', 'UniProt'))
  }
  if (args.experimental_method) {
    const method = String(args.experimental_method).trim().toUpperCase()
    if (!METHODS.has(method)) return { error: `unknown experimental_method: ${args.experimental_method}` }
    nodes.push(textNode('exptl.method', 'exact_match', method))
  }
  if (args.max_resolution != null && args.max_resolution !== '') {
    const resolution = Number(args.max_resolution)
    if (!Number.isFinite(resolution) || resolution <= 0) return { error: 'max_resolution must be a positive number of angstroms' }
    nodes.push(textNode('rcsb_entry_info.resolution_combined', 'less_or_equal', resolution))
  }
  if (args.ligand_comp_id) {
    const comp = String(args.ligand_comp_id).trim().toUpperCase()
    if (!/^[A-Z0-9]{1,3}$/.test(comp)) return { error: `not a chemical component id: ${args.ligand_comp_id}` }
    nodes.push(textNode('rcsb_nonpolymer_entity_container_identifiers.nonpolymer_comp_id', 'exact_match', comp))
  }
  if (!nodes.length) return { error: 'at least one RCSB search criterion is required (query, organism, taxonomy_id, uniprot_accession, experimental_method, max_resolution, or ligand_comp_id)' }
  return { query: nodes.length === 1 ? nodes[0] : { type: 'group', logical_operator: 'and', nodes } }
}

function entityIds(value) {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,\s]+/)
  const ids = []
  for (const item of raw) {
    const text = String(item || '').trim()
    if (!text) continue
    if (!/^[0-9]{1,4}$/.test(text)) return { error: `not a polymer or nonpolymer entity id: ${text}` }
    if (!ids.includes(text)) ids.push(text)
  }
  if (ids.length > MAX_PARTS) return { error: `at most ${MAX_PARTS} entity ids` }
  return { ids }
}

function polymerEntity(raw, includeSequence) {
  const ent = raw.rcsb_polymer_entity || {}
  const ids = raw.rcsb_polymer_entity_container_identifiers || {}
  const poly = raw.entity_poly || {}
  const refs = Array.isArray(ids.reference_sequence_identifiers) ? ids.reference_sequence_identifiers : []
  const organisms = (raw.rcsb_entity_source_organism || []).map((item) => ({
    scientific_name: item.ncbi_scientific_name || item.scientific_name || null,
    ncbi_taxonomy_id: item.ncbi_taxonomy_id ?? null,
  }))
  const record = {
    rcsb_id: raw.rcsb_id || null,
    entry_id: ids.entry_id || null,
    entity_id: ids.entity_id || null,
    description: ent.pdbx_description || null,
    polymer_type: poly.rcsb_entity_polymer_type || null,
    sequence_length: poly.rcsb_sample_sequence_length ?? null,
    mutation_count: poly.rcsb_mutation_count ?? null,
    n_copies_deposited: ent.pdbx_number_of_molecules ?? null,
    formula_weight: ent.formula_weight ?? null,
    asym_ids: ids.asym_ids || [],
    auth_asym_ids: ids.auth_asym_ids || [],
    source_organisms: organisms,
    uniprot_ids: ids.uniprot_ids || refs.filter((item) => item.database_name === 'UniProt').map((item) => item.database_accession),
    reference_sequence_identifiers: refs.map((item) => ({
      database_name: item.database_name || null,
      database_accession: item.database_accession || null,
      entity_sequence_coverage: item.entity_sequence_coverage ?? null,
      reference_sequence_coverage: item.reference_sequence_coverage ?? null,
    })),
  }
  if (includeSequence) record.sequence = poly.pdbx_seq_one_letter_code_can || null
  return record
}

function chemComp(raw, compId) {
  if (!raw) return { comp_id: compId, error: 'not_found' }
  const comp = raw.chem_comp || {}
  const desc = raw.rcsb_chem_comp_descriptor || {}
  return {
    comp_id: comp.id || compId,
    name: comp.name || null,
    formula: comp.formula || null,
    formula_weight: comp.formula_weight ?? null,
    type: comp.type || null,
    inchikey: desc.InChIKey || null,
    smiles: desc.SMILES_stereo || desc.SMILES || null,
  }
}

export const rcsbPdb = {
  id: 'rcsb-pdb',
  name: 'RCSB PDB',
  version: 2,
  baseUrl: DATA,
  hosts: ['data.rcsb.org', 'search.rcsb.org', 'files.rcsb.org'],
  auth: null,
  rateLimit: 'no published hard limit; calls are paced at about 5/s',
  limiter: { minIntervalMs: 200 },
  license: 'CC0-1.0',
  capabilities: ['search', 'get', 'fetch'],
  idHelp: 'four-character PDB id, e.g. 4HHB',
  fileUrl(id, format = 'cif') {
    const pdb = String(id).trim().toUpperCase()
    if (format === 'assembly') return `https://files.rcsb.org/download/${pdb}-assembly1.cif`
    return `https://files.rcsb.org/download/${pdb}.${format === 'pdb' ? 'pdb' : 'cif'}`
  },

  resolveFile(args) {
    const parsed = pdbId(args.id)
    if (parsed.error) return { state: 'bad_request', error: parsed.error }
    const format = args.format || 'cif'
    if (!['cif', 'pdb', 'assembly'].includes(format)) return { state: 'bad_request', error: 'rcsb-pdb fetch format must be cif, pdb, or assembly' }
    return { url: this.fileUrl(parsed.id, format) }
  },

  normalize(entry, now, query = null, endpoint = DATA) {
    const info = entry.rcsb_entry_info || {}
    const acc = entry.rcsb_accession_info || {}
    const ids = entry.rcsb_entry_container_identifiers || {}
    const cit = entry.rcsb_primary_citation || null
    const resolutions = (info.resolution_combined || []).filter((value) => typeof value === 'number')
    const authors = cit?.rcsb_authors || []
    return makeRecord(this, {
      id: entry.rcsb_id,
      url: `https://www.rcsb.org/structure/${entry.rcsb_id}`,
      title: entry.struct?.title,
      fields: {
        method: entry.exptl?.[0]?.method || null,
        experimental_methods: (entry.exptl || []).map((item) => item.method).filter(Boolean),
        resolution_angstrom: resolutions.length ? Math.min(...resolutions) : null,
        resolutions_combined: resolutions.length ? resolutions : null,
        methodology: info.structure_determination_methodology || null,
        polymer_entities: info.polymer_entity_count ?? null,
        polymer_entity_count_protein: info.polymer_entity_count_protein ?? null,
        polymer_entity_count_dna: info.polymer_entity_count_DNA ?? null,
        polymer_entity_count_rna: info.polymer_entity_count_RNA ?? null,
        nonpolymer_entity_count: info.nonpolymer_entity_count ?? null,
        branched_entity_count: info.branched_entity_count ?? null,
        polymer_composition: info.polymer_composition || null,
        ligand_comp_ids: info.nonpolymer_bound_components || null,
        polymer_entity_ids: ids.polymer_entity_ids || null,
        nonpolymer_entity_ids: ids.non_polymer_entity_ids || null,
        atoms: info.deposited_atom_count ?? null,
        molecular_weight_kda: info.molecular_weight ?? null,
        assembly_count: info.assembly_count ?? null,
        deposited: day(acc.deposit_date),
        released: day(acc.initial_release_date),
        revised: day(acc.revision_date),
        status_code: acc.status_code || null,
        citation_title: cit?.title || null,
        citation_journal: cit?.rcsb_journal_abbrev || null,
        citation_year: cit?.year ?? null,
        citation_pubmed: cit?.pdbx_database_id_PubMed ?? null,
        citation_doi: cit?.pdbx_database_id_DOI || null,
        citation_authors: authors.length ? authors.slice(0, 8).join('; ') : null,
        citation_author_count: authors.length || null,
        score: entry._score ?? null,
        file_url: this.fileUrl(entry.rcsb_id),
        assembly_url: this.fileUrl(entry.rcsb_id, 'assembly'),
      },
      endpoint,
      query,
    }, now)
  },

  async _entries(ids, deps, query, scores = new Map()) {
    const res = await call(this, `${DATA}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: ENTRY_QUERY, variables: { ids } }),
    }, deps)
    if (!res.ok) return res
    const entries = res.data?.data?.entries || []
    return {
      ok: true,
      records: entries.filter(Boolean).map((entry) => this.normalize(
        { ...entry, _score: scores.get(entry.rcsb_id) ?? null },
        deps.now,
        query,
        `${DATA}/graphql`,
      )),
    }
  },

  async _entryRest(id, deps) {
    const url = `${DATA}/rest/v1/core/entry/${encodeURIComponent(id)}`
    const res = await call(this, url, {}, deps)
    if (!res.ok) return res
    return { ok: true, entry: res.data || {} }
  },

  async search(args, deps) {
    const built = searchQuery(args)
    if (built.error) return { ok: false, state: 'bad_request', error: built.error }
    const body = {
      query: built.query,
      return_type: 'entry',
      request_options: {
        paginate: { start: 0, rows: args.limit },
        results_content_type: flag(args.include_computed_models) ? ['experimental', 'computational'] : ['experimental'],
      },
    }
    const res = await call(this, SEARCH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, deps)
    if (!res.ok) return res.state === 'not_found' ? { ok: true, records: [] } : res
    const rows = res.data?.result_set || []
    const ids = rows.map((row) => row.identifier)
    if (!ids.length) return { ok: true, records: [], total: res.data?.total_count ?? 0 }
    const scores = new Map(rows.map((row) => [row.identifier, row.score ?? null]))
    const detail = await this._entries(ids, deps, args.query || null, scores)
    if (!detail.ok) return detail
    return { ok: true, records: detail.records, total: res.data?.total_count ?? null }
  },

  async get(args, deps) {
    const parsed = pdbId(args.id)
    if (parsed.error) return { ok: false, state: 'bad_request', error: parsed.error }
    const part = args.part || 'entry'
    if (part === 'entities') return this._entities(parsed.id, args, deps)
    if (part === 'ligands') return this._ligands(parsed.id, args, deps)
    if (part !== 'entry') return { ok: false, state: 'bad_request', error: 'part must be entry, entities, or ligands' }
    const detail = await this._entries([parsed.id], deps, null)
    if (!detail.ok) return detail
    if (!detail.records.length) return { ok: false, state: 'not_found', error: `RCSB PDB: ${parsed.id} not found` }
    return { ok: true, record: detail.records[0] }
  },

  async _entities(id, args, deps) {
    const requested = args.entity_ids == null || args.entity_ids === '' ? null : entityIds(args.entity_ids)
    if (requested?.error) return { ok: false, state: 'bad_request', error: requested.error }
    let ids = requested?.ids || null
    let total = null
    if (!ids) {
      const entry = await this._entryRest(id, deps)
      if (!entry.ok) return entry.state === 'not_found'
        ? { ok: false, state: 'not_found', error: `RCSB PDB: ${id} not found` }
        : entry
      const all = entry.entry?.rcsb_entry_container_identifiers?.polymer_entity_ids || []
      total = all.length
      ids = all.slice(0, MAX_PARTS)
    }
    const entities = []
    for (const entityId of ids) {
      const url = `${DATA}/rest/v1/core/polymer_entity/${encodeURIComponent(id)}/${encodeURIComponent(entityId)}`
      const res = await call(this, url, {}, deps)
      if (!res.ok) {
        entities.push({ entity_id: entityId, error: res.state === 'not_found' ? 'not_found' : res.state })
        continue
      }
      entities.push(polymerEntity(res.data || {}, Boolean(args.include_sequence)))
    }
    return {
      ok: true,
      part: 'entities',
      payload: {
        pdb_id: id,
        n_polymer_entities: total,
        truncated: total != null && total > entities.length,
        entities,
        note: 'Sequence coverage counts the deposited sample, including residues with no coordinates. Read the mmCIF with structure_toolkit to see which residues are present.',
      },
    }
  },

  async _ligands(id, args, deps) {
    const requested = args.entity_ids == null || args.entity_ids === '' ? null : entityIds(args.entity_ids)
    if (requested?.error) return { ok: false, state: 'bad_request', error: requested.error }
    let ids = requested?.ids || null
    let total = null
    let branched = null
    if (!ids) {
      const entry = await this._entryRest(id, deps)
      if (!entry.ok) return entry.state === 'not_found'
        ? { ok: false, state: 'not_found', error: `RCSB PDB: ${id} not found` }
        : entry
      const info = entry.entry?.rcsb_entry_info || {}
      const all = entry.entry?.rcsb_entry_container_identifiers?.non_polymer_entity_ids || []
      total = info.nonpolymer_entity_count ?? all.length
      branched = info.branched_entity_count ?? null
      ids = all.slice(0, MAX_PARTS)
    }
    const ligands = []
    const chem = new Map()
    for (const entityId of ids) {
      const url = `${DATA}/rest/v1/core/nonpolymer_entity/${encodeURIComponent(id)}/${encodeURIComponent(entityId)}`
      const res = await call(this, url, {}, deps)
      if (!res.ok) {
        ligands.push({ entity_id: entityId, comp_id: null, error: res.state === 'not_found' ? 'not_found' : res.state, chem_comp: null })
        continue
      }
      const ident = res.data?.rcsb_nonpolymer_entity_container_identifiers || {}
      const compId = ident.nonpolymer_comp_id || res.data?.pdbx_entity_nonpoly?.comp_id || null
      let compound = null
      if (compId) {
        if (!chem.has(compId)) {
          const comp = await call(this, `${DATA}/rest/v1/core/chemcomp/${encodeURIComponent(compId)}`, {}, deps)
          chem.set(compId, comp.ok ? chemComp(comp.data, compId) : { comp_id: compId, error: comp.state === 'not_found' ? 'not_found' : comp.state })
        }
        compound = chem.get(compId)
      }
      ligands.push({
        entity_id: ident.entity_id || entityId,
        comp_id: compId,
        description: res.data?.pdbx_entity_nonpoly?.name || null,
        auth_asym_ids: ident.auth_asym_ids || [],
        n_copies_deposited: Array.isArray(ident.auth_asym_ids) ? ident.auth_asym_ids.length : null,
        chem_comp: compound,
      })
    }
    return {
      ok: true,
      part: 'ligands',
      payload: {
        pdb_id: id,
        n_nonpolymer_entities: total,
        n_branched_entities: branched,
        truncated: total != null && total > ligands.length,
        ligands,
        note: 'An empty ligand list is not proof that nothing is bound. Sugar chains are branched entities, and a short peptide is a polymer entity. ligand_comp_ids on the entry lists only components linked covalently or through a metal. Ions, buffers, and cryoprotectants appear among nonpolymer entities; structure_toolkit reads them from a saved file.',
      },
    }
  },
}
