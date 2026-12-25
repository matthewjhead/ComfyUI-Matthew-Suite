"""Test only the new cosmetic mapping helper, without loading ComfyUI."""
import ast
import re
import unittest
from pathlib import Path

src = Path(__file__).parent.parent / "__init__.py"
tree = ast.parse(src.read_text())
helper = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "convert_organizer_sections")
env = {"re": re, "ORGANIZER_KEY": "matthew.organizer.sections"}
exec(compile(ast.Module(body=[helper], type_ignores=[]), "<section helper>", "exec"), env)
convert = env["convert_organizer_sections"]
KEY = env["ORGANIZER_KEY"]

def heading(sid, before, occurrence=0, title="Section", color="#abcd12"):
    return dict(id=sid, title=title, before=before, occurrence=occurrence, color=color)

class OrganizerTests(unittest.TestCase):
    def setUp(self):
        self.graph = {"inputs": [
            {"name":"model"},
            {"name":"Upscaler"},
            {"name":"mode.megapixels", "label":"Target MP"},
            {"name":"sampler_name","label":"Sampler"},
            {"name":"noise_seed"},
            {"name":"predictor_VEDA","label":"VEDA predictor"}
        ]}
        self.fields = [{"name":n} for n in ["model","upscaler","target_mp","sampler","noise_seed","veda_predictor"]]
        self.host = {"inputs":[{"name":p["name"],"widget":{"name":p["name"]}} for p in self.graph["inputs"]]}
    def run_mapping(self, headings):
        self.host["properties"] = {KEY:{"version":1,"sections":headings}}
        return convert(self.graph,self.host,self.fields)["sections"]
    def test_exact_name_to_normalized_name(self):
        source=[heading("a","Upscaler",title="UPSCALE"), heading("b","sampler_name",title="SAMPLER"), heading("c","predictor_VEDA",title="VEDA")]
        result=self.run_mapping(source)
        self.assertEqual([x["before"] for x in result],["upscaler","sampler","veda_predictor"])
        self.assertEqual([x["title"] for x in result],["UPSCALE","SAMPLER","VEDA"])
        self.assertEqual([x["color"] for x in result],["#abcd12"]*3)
        self.assertEqual(source[0]["before"],"Upscaler")
    def test_display_alias(self):
        self.assertEqual(self.run_mapping([heading("a","Target MP")])[0]["before"],"target_mp")
    def test_host_widget_alias(self):
        self.host["inputs"][2]["widget"]["name"]="mode_mp"
        self.assertEqual(self.run_mapping([heading("a","mode_mp")])[0]["before"],"target_mp")
    def test_duplicate_widget_alias_occurrence(self):
        self.host["inputs"][2]["widget"]["name"]="same"
        self.host["inputs"][4]["widget"]["name"]="same"
        self.assertEqual([s["before"] for s in self.run_mapping([heading("a","same"),heading("b","same",1)])],["target_mp","noise_seed"])
    def test_invalid_missing_duplicates(self):
        result=self.run_mapping([heading("a","frontend_only"), heading("b","noise_seed",color="invalid"), heading("b","sampler_name"), heading("c","noise_seed",-1)])
        self.assertEqual(result,[heading("b","noise_seed",color="#a9c5e1")])
    def test_legacy_and_deleted_sections(self):
        self.assertEqual(convert(self.graph,self.host,self.fields),{"version":1,"sections":[]})
        self.assertEqual(self.run_mapping([]),[])
    def test_fields_alignment(self):
        self.host["properties"]={KEY:{"version":1,"sections":[heading("a","Upscaler")]}}
        self.assertEqual(convert(self.graph,self.host,self.fields[:-1])["sections"],[])
if __name__=="__main__":
    unittest.main()
