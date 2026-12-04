#!/usr/bin/env python3
"""Check that every curated value is still in its assigned source. No network.

Exit 1 on any error. A passing run only shows the verbatim string occurred in
the named source. It does not show the measurement is correct.
"""
import json
import re
import sys
from pathlib import Path

NUMBER = re.compile(r'-?\d+(?:\.\d+)?')


def squash(text):
    return re.sub(r'\s+', ' ', text).strip()


def load(path):
    document = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(document, dict):
        raise ValueError('curation file must be an object')
    return document, Path(path).resolve().parent


def check(document, base):
    errors = []
    warnings = []
    if document.get('schema_agreed') is not True:
        errors.append('schema was not agreed before extraction')
    required = document.get('sheets_required') or []
    exported = set(document.get('sheets_exported') or [])
    for name in required:
        if name not in exported:
            errors.append(f'sheet {name} was required and was not exported')
    sources = {}
    for source in document.get('sources') or []:
        if not isinstance(source, dict) or not source.get('id') or not source.get('path'):
            errors.append('a source is missing id or path')
            continue
        file_path = (base / source['path']).resolve()
        try:
            file_path.relative_to(base)
        except ValueError:
            errors.append(f"source {source['id']} escapes the curation directory")
            continue
        if not file_path.is_file():
            errors.append(f"source {source['id']} file is missing: {source['path']}")
            continue
        sources[source['id']] = {
            'text': squash(file_path.read_text(encoding='utf-8')),
            'role': source.get('role') or 'fulltext',
            'paper': source.get('paper') or source['id'],
        }
    fulltext_papers = {item['paper'] for item in sources.values() if item['role'] == 'fulltext'}
    rows = document.get('rows') or []
    if not isinstance(rows, list) or not rows:
        errors.append('no rows')
        return errors, warnings
    for index, row in enumerate(rows):
        where = f'row {index}'
        if not isinstance(row, dict):
            errors.append(f'{where} is not an object')
            continue
        for field in ('field', 'value', 'verbatim', 'source', 'locator'):
            if not str(row.get(field) or '').strip():
                errors.append(f'{where} is missing {field}')
        source = sources.get(row.get('source'))
        if row.get('source') and source is None and not any(f'{where} is missing source' == item for item in errors):
            errors.append(f"{where} source {row.get('source')} is not in sources")
        if source is None:
            continue
        verbatim = squash(str(row.get('verbatim') or ''))
        if verbatim and verbatim not in source['text']:
            errors.append(f'{where} verbatim is not in source {row.get("source")}')
        value = squash(str(row.get('value') or ''))
        numbers = NUMBER.findall(value)
        if numbers:
            for number in numbers:
                if number not in verbatim:
                    errors.append(f'{where} value {number} is not in the verbatim')
        elif value and value.casefold() not in verbatim.casefold():
            errors.append(f'{where} value is not in the verbatim')
        if source['role'] == 'abstract' and source['paper'] in fulltext_papers:
            errors.append(f'{where} cites the abstract while a full text for {source["paper"]} is loaded')
        elif source['role'] == 'abstract':
            warnings.append(f'{where} is abstract-only; do not treat it as a full-text curation')
    return errors, warnings


def main(argv):
    if not argv:
        print('usage: check_curation.py curation.json', file=sys.stderr)
        return 2
    try:
        document, base = load(argv[0])
        errors, warnings = check(document, base)
    except (OSError, json.JSONDecodeError, ValueError) as error:
        print(f'ERROR {error}', file=sys.stderr)
        return 2
    print(f'curation: {len(errors)} error(s), {len(warnings)} warning(s)')
    for error in errors:
        print(f'ERROR {error}')
    for warning in warnings:
        print(f'WARNING {warning}')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
