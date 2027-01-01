"""Independent judge for Python: same `ast` before and after. Reads JSON [[a, b], ...] and prints JSON verdicts."""
import ast, json, sys, warnings
warnings.simplefilter("ignore")
sys.setrecursionlimit(20000)
def tree(text):
    try:
        return ast.dump(ast.parse(text.encode()))
    except (SyntaxError, ValueError):
        return None
print(json.dumps([[tree(a) is not None, tree(a) == tree(b)] for a, b in json.load(sys.stdin)]))
