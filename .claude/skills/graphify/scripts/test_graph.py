import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


class GraphTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.nodes = [dict(id=name.lower(), label=name, source_location='L24')
                      for name in ['Alpha', 'Beta', 'Gamma', 'Delta']]
        self.edges = [dict(source='alpha', target='beta', relation='starts', confidence='EXTRACTED'),
                      dict(source='beta', target='gamma', relation='calls', confidence='INFERRED')]

    def put(self, file, **data):
        (self.root / file).write_text(json.dumps(data), encoding='utf-8')

    def cli(self, name, *args, error=None):
        result = subprocess.run([sys.executable, '-X', 'utf8', Path(__file__).with_name(name), *args],
                                cwd=self.root, capture_output=True, encoding='utf-8')
        self.assertEqual(result.returncode, 2 if error else 0, result.stderr)
        if error:
            self.assertIn(error, result.stderr)
        return result.stdout.strip()

    def test_read(self):
        def read(*args, **kwargs):
            return self.cli('read_graph.py', '--graph', 'graph.json', *args, **kwargs)
        read('query', 'alpha', error='Run /graphify')
        self.put('graph.json', directed=True, nodes=self.nodes, links=self.edges)
        read('query', 'alpha', '--budget', '0', error='positive')
        read('path', 'Gamma', 'Alpha', error='No path')
        read('explain', 'Missing', error='No matching')
        self.assertIn('2 hops', read('path', 'Alpha', 'Gamma'))
        self.assertIn('EXTRACTED', read('explain', 'Alpha'))
        self.assertIn('L24', read('query', 'Alpha'))
        self.assertIn('DFS', read('query', 'Alpha', '--dfs'))
        self.assertEqual(len(read('query', 'Alpha', '--budget', '5')), 20)
        self.put('graph.json', directed=True, multigraph=True, nodes=self.nodes,
                 links=self.edges + [dict(self.edges[0], relation='extra')])
        self.assertIn('extra', read('path', 'Alpha', 'Gamma'))

    def test_merge(self):
        self.put('.graphify_ast.json', nodes=self.nodes[:2], edges=self.edges[:1])
        self.put('.graphify_cached.json', nodes=[dict(id='alpha'), self.nodes[2]],
                 edges=self.edges[1:], input_tokens=500)
        self.cli('merge.py', error='semantic_new')
        self.cli('merge.py', '--cached-only')
        result = self.root / '.graphify_extract.json'
        self.assertEqual(json.loads(result.read_text())['input_tokens'], 0)
        before = result.read_bytes()
        for data, reason in [
            ({'nodes': None}, 'nodes array'),
            ({'nodes': [{}]}, 'node id'),
            ({'edges': [dict(source='beta', target='unknown')]}, 'endpoint'),
            ({'hyperedges': [dict(nodes=['alpha', 'beta', 'alpha'])]}, 'hyperedge')
        ]:
            self.put('.graphify_semantic_new.json', **{'nodes': [], 'edges': [], **data})
            self.cli('merge.py', error=reason)
            self.assertEqual(result.read_bytes(), before)
        self.put('.graphify_semantic_new.json', nodes=self.nodes[2:], edges=[], input_tokens=42,
                 hyperedges=[dict(nodes=['alpha', 'gamma', 'delta'])])
        self.cli('merge.py')
        output = json.loads(result.read_text())
        self.assertEqual(output['nodes'], self.nodes)
        self.assertEqual(output['edges'], self.edges)
        self.assertEqual(output['input_tokens'], 42)
        self.assertEqual(len(output['hyperedges']), 1)


if __name__ == '__main__':
    unittest.main()
