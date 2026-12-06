/**
 * Reactome, STRING, IntAct, and Complex Portal. No network.
 */
import assert from 'node:assert/strict'
import { runReactome } from '../reactome.js'
import { runStringdb } from '../stringdb.js'
import { runIntact } from '../intact.js'
import { runComplexportal } from '../complexportal.js'
import { suggestByKeywords } from '../literature-search.js'

function ok(data) {
  return { ok: true, status: 200, data }
}

{
  let posted
  const data = await runReactome({ symbols: 'TP53, BRCA1', max_records: 2 }, { signal: null }, {
    fetchText: async (url) => {
      assert.match(url, /database\/version/)
      return ok('98\n')
    },
    fetchJson: async (url, init) => {
      assert.match(url, /pageSize=2/)
      assert.match(url, /species=9606/)
      posted = init.body
      return ok({
        identifiersNotFound: 0,
        pathwaysFound: 3,
        pathways: [{ stId: 'R-HSA-1', name: 'p53 pathway', species: { name: 'Homo sapiens' }, inDisease: false, entities: { found: 2, total: 4, ratio: 0.01, pValue: 1e-6, fdr: 0.01 } }],
      })
    },
  })
  assert.equal(posted, 'TP53\nBRCA1')
  assert.equal(data.reactome_version, '98')
  assert.equal(data.pathways[0].entities_pvalue, 1e-6)
  assert.equal(data.pathways_found, 3)
  assert.equal(data.truncated, true)
  assert.match(data.note, /Reactome's/)
  assert.match(data.note, /KEGG/)
}

{
  let called = false
  const data = await runReactome({ symbols: 'TP53, TP53' }, { signal: null }, {
    fetchText: async () => { called = true; return ok('98') },
  })
  assert.match(data.error, /duplicate/)
  assert.equal(called, false)
}

{
  const bodies = []
  const data = await runStringdb({ action: 'map', symbols: 'TP53, NOPE' }, { signal: null }, {
    fetchJson: async (url, init) => {
      bodies.push(new URLSearchParams(init.body))
      if (url.endsWith('/version')) return ok([{ string_version: '12.0', stable_address: 'https://version-12-0.string-db.org' }])
      return ok([{ queryIndex: 0, stringId: '9606.ENSP1', preferredName: 'TP53', ncbiTaxonId: 9606 }])
    },
  })
  assert.equal(bodies[1].get('species'), '9606')
  assert.equal(data.mapped[0].preferred_name, 'TP53')
  assert.deepEqual(data.unmapped, ['NOPE'])
  assert.equal(data.string_release, '12.0')
}

{
  let networked = false
  const data = await runStringdb({ action: 'network', symbols: 'NOPE' }, { signal: null }, {
    fetchJson: async (url) => url.endsWith('/version') ? ok([{ string_version: '12.0' }]) : ok([]),
    fetchText: async () => { networked = true; return ok('') },
  })
  assert.deepEqual(data.unmapped, ['NOPE'])
  assert.equal(data.edges.length, 0)
  assert.equal(networked, false)
}

{
  const data = await runStringdb({ action: 'network', symbols: 'TP53', required_score: 700 }, { signal: null }, {
    fetchJson: async (url) => {
      if (url.endsWith('/version')) return ok([{ string_version: '12.0' }])
      return ok([{ queryIndex: 0, stringId: '9606.ENSP1', preferredName: 'TP53', ncbiTaxonId: 9606 }])
    },
    fetchText: async (url, init) => {
      assert.match(url, /\/api\/tsv\/network/)
      assert.equal(new URLSearchParams(init.body).get('required_score'), '700')
      return ok('stringId_A\tstringId_B\tpreferredName_A\tpreferredName_B\tscore\tnscore\tfscore\tpscore\tascore\tescore\tdscore\ttscore\n9606.ENSP1\t9606.ENSP2\tTP53\tMDM2\t0.9\t0\t0\t0\t0\t0.4\t0.2\t0.1\n')
    },
  })
  assert.equal(data.n_edges, 1)
  assert.equal(data.edges[0].score, 0.9)
  assert.equal(data.edges[0].evidence.escore, 0.4)
  assert.equal(data.edges[0].evidence.nscore, undefined)
  assert.deepEqual(data.added, ['MDM2'])
  assert.match(data.note, /not an IntAct/)
}

{
  const data = await runIntact({ action: 'interactions', query: 'P04637' }, { signal: null }, {
    fetchJson: async (url, init) => {
      assert.equal(init.method, 'POST')
      assert.match(url, /minMIScore=0\.45/)
      return ok({ data: { totalElements: 40, content: [{ ac: 'EBI-1', idA: 'P04637 (uniprotkb)', idB: 'Q00987 (uniprotkb)', moleculeA: 'p53', moleculeB: 'mdm2', intactMiscore: 0.8, negative: false, publicationPubmedIdentifier: '123' }] } })
    },
  })
  assert.equal(data.records[0].id_a, 'P04637')
  assert.equal(data.records[0].id_a_database, 'uniprotkb')
  assert.equal(data.total_elements, 40)
  assert.equal(data.records_truncated, true)
  assert.match(data.note, /negative true/)
}

{
  let called = false
  const data = await runIntact({ action: 'interactor', query: 'a/b' }, { signal: null }, {
    fetchJson: async () => { called = true; return ok({}) },
  })
  assert.match(data.error, /slash/)
  assert.equal(called, false)
}

{
  const data = await runIntact({ action: 'details', interaction_ac: 'EBI-9' }, { signal: null }, {
    fetchJson: async () => ({ ok: true, status: 200, data: null }),
  })
  assert.equal(data.error, 'not_found')
}

{
  const data = await runComplexportal({ action: 'search', accession: 'P24941' }, { signal: null }, {
    fetchJson: async (url) => {
      assert.match(decodeURIComponent(url), /pxref:"P24941"/)
      assert.match(url, /number=15/)
      return ok({ totalNumberOfResults: 2, elements: [{ complexAC: 'CPX-10', complexName: 'CDK2 complex', organismName: 'Homo sapiens; 9606', predictedComplex: false, interactors: [{ identifier: 'P24941', name: 'CDK2', interactorType: 'protein', stochiometry: 'minValue: 1, maxValue: 1' }] }] })
    },
  })
  assert.equal(data.complexes[0].complex_ac, 'CPX-10')
  assert.equal(data.truncated, true)
  assert.match(data.note, /not an IntAct/)
}

{
  const data = await runComplexportal({ action: 'complex', accession: 'CPX-2158' }, { signal: null }, {
    fetchJson: async () => ok({
      complexAc: 'CPX-2158', ac: 'EBI-1', name: 'Example', species: 'Homo sapiens; 9606', predictedComplex: true,
      evidenceType: { identifier: 'ECO:0005543', description: 'imported' },
      participants: [{ identifier: 'P24941', name: 'CDK2', interactorType: 'protein', bioRole: 'enzyme', stochiometry: 'minValue: 1, maxValue: 2' }],
    }),
  })
  assert.equal(data.records[0].predicted_complex, true)
  assert.equal(data.records[0].participants[0].stoichiometry_max, 2)
  assert.equal(data.records[0].evidence.eco_code, 'ECO:0005543')
}

const pathway = suggestByKeywords('Reactome pathway enrichment for TP53')
assert.ok(pathway.some((item) => item.tool === 'reactome'))
const association = suggestByKeywords('STRING functional association of TP53 and MDM2')
assert.ok(association.some((item) => item.tool === 'stringdb'))
const beads = suggestByKeywords('a string of control experiments')
assert.equal(beads.some((item) => item.tool === 'stringdb'), false)
const interaction = suggestByKeywords('IntAct protein-protein interaction for TP53')
assert.ok(interaction.some((item) => item.tool === 'intact'))
const complex = suggestByKeywords('Complex Portal macromolecular complex CPX-2158')
assert.ok(complex.some((item) => item.tool === 'complexportal'))

console.log('pathways ok')
