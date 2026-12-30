import argparse
import json
from pathlib import Path

import networkx as nx


def read_graph(path):
    if not path.is_file():
        raise ValueError('Run /graphify <path> first.')
    data = json.loads(path.read_text(encoding='utf-8'))
    if data.get('multigraph'):
        graph = nx.MultiDiGraph() if data.get('directed') else nx.MultiGraph()
    else:
        graph = nx.DiGraph() if data.get('directed') else nx.Graph()
    graph.add_nodes_from((node['id'], node) for node in data['nodes'])
    graph.add_edges_from((edge['source'], edge['target'], edge) for edge in data['links'])
    return graph


def label(graph, node):
    return str(graph.nodes[node].get('label', node))


def match(graph, query, count=1):
    words = [word.lower() for word in query.split() if len(word) > (3 if count > 1 else 0)]
    scores = {node: sum(word in label(graph, node).lower() for word in words) for node in graph}
    matches = sorted((node for node in graph if scores[node]), key=scores.get, reverse=True)
    if not matches:
        raise ValueError(f'No matching node for {query!r}.')
    return matches[:count], scores


def render(graph, args):
    if args.command == 'path':
        source, target = [match(graph, term)[0][0] for term in (args.source, args.target)]
        nodes = nx.shortest_path(graph, source, target)
        edges = zip(nodes, nodes[1:])
        yield f'Shortest path ({len(nodes) - 1} hops)'
    elif args.command == 'explain':
        nodes, _ = match(graph, args.term)
        node = nodes[0]
        edges = [(node, other) for other in graph.neighbors(node)]
        yield f'{label(graph, node)} ({graph.nodes[node].get("file_type", "unknown")}, degree {graph.degree(node)})'
        nodes += list(graph.neighbors(node))
    else:
        roots, scores = match(graph, args.question, 3)
        visit, depth = (nx.dfs_edges, 6) if args.dfs else (nx.bfs_edges, 3)
        edges = list(dict.fromkeys(edge for root in roots for edge in visit(graph, root, depth_limit=depth)))
        found = dict.fromkeys(roots + [target for _, target in edges])
        nodes = sorted(found, key=scores.get, reverse=True)
        yield ('DFS' if args.dfs else 'BFS') + ' from ' + ', '.join(label(graph, r) for r in roots)
    for node in nodes:
        data = graph.nodes[node]
        yield f'NODE {label(graph, node)} [{data.get("source_file", "")} {data.get("source_location", "")}]'
    for a, b in edges:
        data = graph.get_edge_data(a, b)
        for edge in data.values() if graph.is_multigraph() else [data]:
            yield f'{label(graph, a)} --{edge.get("relation", "")} [{edge.get("confidence", "")}]--> {label(graph, b)}'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--graph', type=Path, default=Path('graphify-out/graph.json'))
    commands = parser.add_subparsers(dest='command', required=True)
    query = commands.add_parser('query')
    query.add_argument('question')
    query.add_argument('--dfs', action='store_true')
    query.add_argument('--budget', type=int, default=2000)
    path = commands.add_parser('path')
    path.add_argument('source')
    path.add_argument('target')
    commands.add_parser('explain').add_argument('term')
    args = parser.parse_args()
    try:
        if args.command == 'query' and args.budget < 1:
            parser.error('Use a positive --budget.')
        output = '\n'.join(render(read_graph(args.graph), args))
        if args.command == 'query' and len(output) > args.budget * 4:
            output = output[:args.budget * 4 - 1] + '…'
        print(output)
    except (KeyError, ValueError, nx.NetworkXNoPath) as error:
        parser.error(str(error))
