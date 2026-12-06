import assert from 'node:assert/strict'
import { apply as applyChebi, runChebi } from '../chebi.js'
import { apply as applyBinding, runBindingdb } from '../bindingdb.js'
import { apply as applyRhea, runRhea } from '../rhea.js'
import { apply as applyZinc, runZinc } from '../zinc.js'
import { suggestByKeywords } from '../literature-search.js'
import { resetLimitersForTests } from '../search-http.js'

function chebiFetch(url) {
  if (url.includes('/es_search/')) {
    return Promise.resolve({ ok: true, status: 200, data: { total: 3, number_pages: 1, results: [{ _score: 12, _source: { chebi_accession: 'CHEBI:27732', name: 'caffeine', stars: 3, formula: 'C8H10N4O2', inchikey: 'RYYVLZVUVIJVGH-UHFFFAOYSA-N', monoisotopicmass: 194.08 } }] } })
  }
  if (url.includes('/compound/27732/')) {
    return Promise.resolve({ ok: true, status: 200, data: {
      chebi_accession: 'CHEBI:27732', name: 'caffeine', definition: 'A methylxanthine.', stars: 3,
      chemical_data: { formula: 'C8H10N4O2', charge: 0, mass: 194.19, monoisotopic_mass: 194.08 },
      default_structure: { smiles: 'CN1C=NC2=C1C(=O)N(C(=O)N2C)C', standard_inchi_key: 'RYYVLZVUVIJVGH-UHFFFAOYSA-N' },
      names: { SYNONYM: [{ name: '1,3,7-trimethylxanthine' }], 'IUPAC NAME': [{ name: '1,3,7-trimethylpurine-2,6-dione' }] },
      database_accessions: { PubChem: [{ accession_number: '2519', source_name: 'PubChem', url: 'https://pubchem.ncbi.nlm.nih.gov/compound/2519' }] },
      roles_classification: [{ chebi_accession: 'CHEBI:35703', name: 'xenobiotic' }],
      ontology_relations: {
        outgoing_relations: [{ relation_type: 'has role', init_id: 27732, init_name: 'caffeine', final_id: 35703, final_name: 'xenobiotic' }],
        incoming_relations: [],
      },
    } })
  }
  if (url.includes('/compound/1/')) return Promise.resolve({ ok: false, status: 404, error: 'HTTP 404' })
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

function bindingFetch(url) {
  if (url.includes('getLigandsByUniprots')) {
    return Promise.resolve({ ok: true, status: 200, data: { getLindsByUniprotsResponse: { affinities: [
      { query: 'EGFR', monomerid: '1', smile: 'C', affinity_type: 'IC50', affinity: '>1000', pmid: '1', doi: null },
      { query: 'EGFR mutant', monomerid: '2', smile: 'N', affinity_type: 'Ki', affinity: '3', pmid: '2', doi: '10.1/x' },
    ] } } })
  }
  if (url.includes('getTargetByCompound')) {
    return Promise.resolve({ ok: true, status: 200, data: { 'bdb.hit': '1', 'bdb.affinities': [
      { 'bdb.monomerid': '9', 'bdb.smiles': 'CCO', 'bdb.inhibitor': 'ethanol', 'bdb.target': 'ADH', 'bdb.species': 'Homo sapiens', 'bdb.affinity_type': 'Ki', 'bdb.affinity': '10', 'bdb.tanimoto': '1.0' },
    ] } })
  }
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

function rheaFetch(url, options = {}) {
  const query = new URLSearchParams(options.body).get('query') || ''
  if (query.includes('COUNT')) return Promise.resolve({ ok: true, status: 200, data: { results: { bindings: [{ n: { value: '2' } }] } } })
  if (query.includes('?p ?o')) {
    return Promise.resolve({ ok: true, status: 200, data: { results: { bindings: [
      { p: { value: 'http://rdf.rhea-db.org/equation' }, o: { value: 'A = B' } },
      { p: { value: 'http://rdf.rhea-db.org/status' }, o: { value: 'http://rdf.rhea-db.org/Approved' } },
      { p: { value: 'http://rdf.rhea-db.org/isTransport' }, o: { value: 'false' } },
      { p: { value: 'http://rdf.rhea-db.org/ec' }, o: { value: 'http://purl.uniprot.org/enzyme/2.1.1.160' } },
      { p: { value: 'http://rdf.rhea-db.org/directionalReaction' }, o: { value: 'http://rdf.rhea-db.org/10281' } },
    ] } } })
  }
  if (query.includes('?side')) {
    return Promise.resolve({ ok: true, status: 200, data: { results: { bindings: [
      { side: { value: 'http://rdf.rhea-db.org/10280_L' }, coefProp: { value: 'http://rdf.rhea-db.org/contains1' }, cacc: { value: 'CHEBI:1' }, cname: { value: 'left' } },
      { side: { value: 'http://rdf.rhea-db.org/10280_R' }, coefProp: { value: 'http://rdf.rhea-db.org/contains2' }, cacc: { value: 'CHEBI:2' }, cname: { value: 'right' } },
    ] } } })
  }
  if (query.includes('CHEBI_27732')) {
    return Promise.resolve({ ok: true, status: 200, data: { results: { bindings: [{ accession: { value: 'RHEA:10280' }, equation: { value: 'A = B' }, status: { value: 'http://rdf.rhea-db.org/Approved' } }] } } })
  }
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${query.slice(0, 80)}` })
}

function zincFetch(url, options = {}) {
  if (options.method === 'POST') return Promise.resolve({ ok: true, status: 200, data: { task: 'task-1' } })
  return Promise.resolve({ ok: true, status: 200, data: { status: 'SUCCESS', result: { zinc22: [{ zinc_id: 'ZINC000000000053', smiles: 'CC(=O)O', tranche_name: 'H05P120', catalogs: 'vendor' }], zinc20: [] } } })
}

try {
  for (const [apply, name] of [[applyChebi, 'chebi'], [applyBinding, 'bindingdb'], [applyRhea, 'rhea'], [applyZinc, 'zinc']]) {
    let tool
    apply({ tools: { register: (registered) => { tool = registered } } })
    assert.equal(tool.name, name)
  }
  const search = await runChebi({ term: 'caffeine' }, {}, { fetchJson: chebiFetch })
  assert.equal(search.results[0].chebi_accession, 'CHEBI:27732')
  assert.equal(search.results[0].stars, 3)
  const entity = await runChebi({ action: 'entity', chebi_id: 'CHEBI:27732' }, {}, { fetchJson: chebiFetch })
  assert.equal(entity.inchikey, 'RYYVLZVUVIJVGH-UHFFFAOYSA-N')
  assert.equal(entity.roles[0].name, 'xenobiotic')
  const ontology = await runChebi({ action: 'ontology', id: '27732', relation_type: 'has role' }, {}, { fetchJson: chebiFetch })
  assert.equal(ontology.outgoing_relations[0].final_chebi_id, 'CHEBI:35703')
  assert.equal((await runChebi({ action: 'entity', chebi_id: 'CHEBI:1' }, {}, { fetchJson: chebiFetch })).found, false)

  const ligands = await runBindingdb({ uniprot: 'p00533', affinity_cutoff_nm: 1000 }, {}, { fetchJson: bindingFetch })
  assert.equal(ligands.rows.find((row) => row.affinity_type === 'Ki').affinity, '3')
  assert.equal(ligands.rows.find((row) => row.affinity.startsWith('>')).affinity, '>1000')
  assert.equal(ligands.n_rows_by_type.IC50, 1)
  const targets = await runBindingdb({ action: 'targets', smiles: 'CCO', similarity: 1 }, {}, { fetchJson: bindingFetch })
  assert.equal(targets.rows[0].target_name, 'ADH')
  assert.equal(targets.api_hit_count, 1)

  const reactions = await runRhea({ query: 'CHEBI:27732' }, {}, { fetchJson: rheaFetch })
  assert.equal(reactions.query_type, 'chebi')
  assert.equal(reactions.reactions[0].rhea_id, 'RHEA:10280')
  assert.equal(reactions.api_total, 2)
  const reaction = await runRhea({ action: 'reaction', rhea_id: '10280' }, {}, { fetchJson: rheaFetch })
  assert.equal(reaction.left_side[0].compound_accession, 'CHEBI:1')
  assert.equal(reaction.right_side[0].coefficient, '2')
  assert.equal(reaction.ec_numbers[0], '2.1.1.160')
  assert.equal(reaction.directional_reactions[0], 'RHEA:10281')
  assert.equal((await runRhea({ query: '2.1.1.-' }, {}, { fetchJson: rheaFetch })).error.includes('full EC'), true)

  const zinc = await runZinc({ smiles: 'CC(=O)O', dist: 0 }, {}, { fetchJson: zincFetch })
  assert.equal(zinc.records[0].zinc_id, 'ZINC000000000053')
  assert.equal(zinc.records[0].tranche_properties.heavy_atoms, 5)
  assert.equal(zinc.records[0].tranche_properties.logp, 1.2)
  const files = await runZinc({ action: 'files', zinc_id: 'ZINC000000000053' }, {}, { fetchJson: zincFetch })
  assert.equal(files.structures[0].found, true)
  assert.match(files.structures[0].download.tranche_path_pattern, /H05P120/)
  assert.equal((await runZinc({ dist: 9, smiles: 'C' }, {}, { fetchJson: zincFetch })).error.includes('dist'), true)

  assert.ok(suggestByKeywords('ChEBI entry for caffeine').some((item) => item.tool === 'chebi'))
  assert.ok(suggestByKeywords('BindingDB affinities for EGFR').some((item) => item.tool === 'bindingdb'))
  assert.ok(suggestByKeywords('Rhea reaction RHEA:10280').some((item) => item.tool === 'rhea'))
  assert.ok(suggestByKeywords('ZINC22 purchasable analog').some((item) => item.tool === 'zinc'))
  console.log('small molecules ok')
} finally {
  resetLimitersForTests()
}
