import assert from 'node:assert/strict'
import { apply, runEmdb } from '../emdb.js'
import { suggestByKeywords } from '../literature-search.js'
import { resetLimitersForTests } from '../search-http.js'

const ENTRY = {
  emdb_id: 'EMD-11638',
  admin: {
    title: { valueOf_: 'Cryo-EM structure of apoferritin' },
    current_status: { code: { valueOf_: 'REL' } },
    key_dates: { deposition: '2020-08-20T00:00:00', map_release: '2020-10-28T00:00:00' },
  },
  crossreferences: {
    pdb_list: { pdb_reference: [{ pdb_id: '7a4m' }] },
    citation_list: {
      primary_citation: {
        citation_type: {
          title: 'A paper',
          journal_abbreviation: 'Nature',
          year: '2020',
          author: [{ valueOf_: 'Nakane T' }],
          external_references: [{ type_: 'DOI', valueOf_: '10.1/x' }, { type_: 'PMID', valueOf_: '123' }],
        },
      },
    },
  },
  structure_determination_list: {
    structure_determination: [{
      method: 'singleParticle',
      aggregation_state: 'particle',
      image_processing: [{ final_reconstruction: { resolution: { valueOf_: '1.22', units: 'A' }, resolution_method: 'FSC 0.143 CUT-OFF' } }],
      microscopy_list: { microscopy: [{ microscope: 'TITAN', acceleration_voltage: { valueOf_: '300', units: 'kV' }, image_recording_list: { image_recording: [] } }] },
      specimen_preparation_list: { specimen_preparation: [{ buffer: { ph: 7.5, details: 'HEPES' }, grid: { material: 'GOLD' }, vitrification: { cryogen_name: 'ETHANE' } }] },
    }],
  },
  sample: {
    name: { valueOf_: 'Apoferritin' },
    macromolecule_list: { macromolecule: [{ macromolecule_id: 1, name: { valueOf_: 'Ferritin' }, number_of_copies: '1', natural_source: { organism: { valueOf_: 'Mus musculus', ncbi: 10090 } }, sequence: { external_references: [{ type_: 'UNIPROTKB', valueOf_: 'P09528' }] } }] },
  },
  map: {
    file: 'emd_11638.map.gz',
    format: 'CCP4',
    size_kbytes: 67109,
    dimensions: { col: 256, row: 256, sec: 256 },
    pixel_spacing: { x: { valueOf_: '0.5332', units: 'A' }, y: { valueOf_: '0.5332', units: 'A' }, z: { valueOf_: '0.5332', units: 'A' } },
    contour_list: { contour: [{ level: 0.116, primary: true, source: 'AUTHOR' }] },
    symmetry: { space_group: 1 },
  },
}

const ANALYSIS = {
  11638: {
    resolution: { value: 1.22 },
    qscore: { allmodels_average_qscore: 0.911, residue: ['A:5 PRO', 'should-not-leak'] },
    atom_inclusion_by_level: { average_ai_allmodels: 0.752, all_atom: [1, 0] },
    recommended_contour_level: { recl: 0.116 },
    predicated_contour_level: { primary: { value: 0.106 } },
  },
}

function fakeFetchJson(url) {
  if (url.includes('/facet/')) return Promise.resolve({ ok: true, status: 200, data: { current_status: { rel: 2, obs: 1 } } })
  if (url.includes('/entry/EMD-11638')) return Promise.resolve({ ok: true, status: 200, data: ENTRY })
  if (url.includes('/entry/EMD-999999')) return Promise.resolve({ ok: false, status: 404, error: 'HTTP 404' })
  if (url.includes('/analysis/EMD-11638')) return Promise.resolve({ ok: true, status: 200, data: ANALYSIS })
  if (url.includes('/analysis/EMD-999999')) return Promise.resolve({ ok: false, status: 404, error: 'HTTP 404' })
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

function fakeFetchText(url) {
  if (url.includes('/search/')) {
    return Promise.resolve({
      ok: true,
      status: 200,
      data: 'emdb_id,title,resolution,structure_determination_method,fitted_pdbs,current_status,release_date\nEMD-20,Second,2.0,singleParticle,,REL,2020-01-01\nEMD-3,"First, quoted",1.2,singleParticle,7a4m,OBS,2019-01-01\n',
    })
  }
  return Promise.resolve({ ok: false, status: 500, error: `unexpected ${url}` })
}

const deps = { fetchJson: fakeFetchJson, fetchText: fakeFetchText }

try {
  let tool
  apply({ tools: { register: (registered) => { tool = registered } } })
  assert.equal(tool.name, 'emdb')

  const search = await runEmdb({ action: 'search', query: 'title:"apoferritin"', max_records: 15 }, {}, deps)
  assert.equal(search.num_found_released, 2)
  assert.equal(search.records[0].emdb_id, 'EMD-3')
  assert.equal(search.records[0].title, 'First, quoted')
  assert.equal(search.records[0].current_status, 'OBS')
  assert.equal(search.records[1].current_status, 'REL')
  assert.equal(search.released_complete, false)
  assert.equal((await runEmdb({ query: 'title/apo' }, {}, deps)).error.includes('Solr'), true)

  const entry = await runEmdb({ action: 'entry', emdb_id: '11638' }, {}, deps)
  assert.equal(entry.records[0].title, 'Cryo-EM structure of apoferritin')
  assert.equal(entry.records[0].resolution_angstrom, 1.22)
  assert.deepEqual(entry.records[0].fitted_pdb_ids, ['7a4m'])
  assert.equal(entry.records[0].citation.doi, '10.1/x')
  assert.equal(entry.records[0].map.file, 'emd_11638.map.gz')
  assert.equal((await runEmdb({ action: 'entry', id: 'EMD-999999' }, {}, deps)).records[0].error, 'not_found')

  const map = await runEmdb({ action: 'section', emdb_id: 'emd-11638', section: 'map' }, {}, deps)
  assert.equal(map.records[0].contour_levels[0].level, 0.116)
  assert.equal(map.records[0].pixel_spacing_angstrom.x.value, 0.5332)
  const sample = await runEmdb({ action: 'section', emdb_id: 'EMD-11638', section: 'sample' }, {}, deps)
  assert.equal(sample.records[0].macromolecules[0].sequence_external_references[0].id, 'P09528')
  const imaging = await runEmdb({ action: 'section', emdb_id: 'EMD-11638', section: 'imaging' }, {}, deps)
  assert.equal(imaging.records[0].microscopy[0].acceleration_voltage.value, 300)

  const validation = await runEmdb({ action: 'validation', emdb_id: 'EMD-11638, 999999' }, {}, deps)
  assert.equal(validation.records[0].qscore_average, 0.911)
  assert.equal(validation.records[0].atom_inclusion_average, 0.752)
  assert.equal(JSON.stringify(validation).includes('should-not-leak'), false)
  assert.equal(validation.records[1].has_validation_analysis, false)
  assert.equal(validation.records[1].error, 'not_found')

  const suggested = suggestByKeywords('cryo-EM map EMD-11638 in the electron microscopy data bank')
  assert.ok(suggested.some((item) => item.tool === 'emdb'))
  console.log('emdb ok')
} finally {
  resetLimitersForTests()
}
