#!/usr/bin/env python3
"""Two-tier citation reading of a citation-audit JSON file. No network.

Tier names match citationTier in citation-audit.js. Entailment is allowed only
when the existence tier is not major and full_text is oa or uploaded.
Exit 0 when the file is readable. Exit 2 when it is not.
"""
import json
import sys

# Keep these sets in step with MAJOR_CODES, MINOR_CODES, and UNVERIFIED_CODES
# in citation-audit.js.
MAJOR = {
    'doi_not_registered', 'invalid_doi', 'title_mismatch', 'first_author_mismatch', 'retracted',
}
MINOR = {
    'venue_mismatch', 'year_mismatch', 'corrected', 'missing_field', 'duplicate',
    'expression_of_concern', 'style_issue', 'uncited',
}
UNVERIFIED = {
    'no_doi', 'crossref_unavailable', 'integrity_unknown', 'not_checked',
    'title_uncomparable', 'venue_uncomparable', 'first_author_uncomparable',
}


def tier_of(findings):
    codes = [item.get('code') for item in findings or [] if isinstance(item, dict)]
    if any(code in MAJOR for code in codes):
        return 'major'
    if any(code in MINOR for code in codes):
        return 'minor'
    if not codes:
        return 'no_issue'
    return 'unverified'


def entailment(tier, full_text):
    kind = (full_text or 'none').strip().lower()
    if tier == 'major':
        return 'inconclusive', 'existence is a major inconsistency; do not judge the claim against this record'
    if kind in ('oa', 'uploaded'):
        return 'allowed', 'read the full text; do not decide from the abstract'
    if kind == 'abstract':
        return 'inconclusive', 'an abstract is not full text'
    if kind == 'paywalled':
        return 'inconclusive', 'paywalled; tell the user and do not fetch the closed paper'
    return 'inconclusive', 'no full text; leave the claim for the human'


def classify(document):
    refs = document.get('references') if isinstance(document, dict) else None
    if refs is None and isinstance(document, list):
        refs = document
    if not isinstance(refs, list):
        raise ValueError('expected references')
    rows = []
    for ref in refs:
        if not isinstance(ref, dict):
            raise ValueError('each reference must be an object')
        findings = ref.get('findings') or []
        tier = tier_of(findings)
        decision, reason = entailment(tier, ref.get('full_text'))
        rows.append({
            'key': ref.get('key') or '',
            'tier': tier,
            'entailment': decision,
            'reason': reason,
        })
    return rows


def main(argv):
    path = argv[0] if argv else None
    raw = open(path, encoding='utf-8').read() if path else sys.stdin.read()
    try:
        rows = classify(json.loads(raw))
    except (OSError, json.JSONDecodeError, ValueError) as error:
        print(f'ERROR {error}', file=sys.stderr)
        return 2
    for row in rows:
        print(f"{row['key']}\t{row['tier']}\t{row['entailment']}\t{row['reason']}")
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
