import argparse
import json
from pathlib import Path


def read(name, optional=False):
    file = Path(f'.graphify_{name}.json')
    if optional and not file.exists():
        return {'nodes': [], 'edges': []}
    data = json.loads(file.read_text(encoding='utf-8-sig'))
    for key in ('nodes', 'edges'):
        if not isinstance(data.get(key), list):
            raise ValueError(f'Provide a {key} array in {file}.')
    return data


def merge(*parts):
    nodes = {}
    result = {'edges': [], 'hyperedges': []}
    for part in parts:
        for node in part['nodes']:
            if not node.get('id'):
                raise ValueError('Supply a nonempty node id before merging.')
            nodes.setdefault(node['id'], node)
        for key in result:
            result[key].extend(part.get(key, []))
    for edge in result['edges']:
        if edge.get('source') not in nodes or edge.get('target') not in nodes:
            raise ValueError('Supply both endpoint nodes for ' + str(edge))
    for edge in result['hyperedges']:
        ids = set(edge['nodes'])
        if len(ids) < 3 or ids - nodes.keys():
            raise ValueError('Supply at least three distinct known hyperedge nodes.')
    result['nodes'] = list(nodes.values())
    for key in ('input_tokens', 'output_tokens'):
        result[key] = parts[-1].get(key, 0)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--cached-only', action='store_true')
    args = parser.parse_args()
    try:
        ast = read('ast')
        cached = read('cached', optional=not args.cached_only)
        new = {'nodes': [], 'edges': []} if args.cached_only else read('semantic_new')
        output = merge(ast, cached, new)
        text = json.dumps(output, indent=2)
        Path('.graphify_extract.json').write_text(text, encoding='utf-8')
        print(len(output['nodes']), 'nodes,', len(output['edges']), 'edges')
    except (KeyError, OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
