from client import Client
from splat_tools import knowledge


def test_each_entry_has_project_editing_rule(configured):
    rule = ("Change the project only through these tools. If a check fails and no tool fixes it, "
            "stop and tell the user what failed.")
    for entry in knowledge.ENTRIES:
        assert rule in knowledge.how_to(entry)


def test_lesson_by_tag(configured):
    answer = Client(configured).call("lesson", tag="pixel-radius")
    assert answer["ok"] and "[pixel-radius]" in answer["text"] and "512" in answer["text"]


def test_lesson_unknown(configured):
    answer = Client(configured).call("lesson", tag="pixle-radius")
    assert not answer["ok"] and "pixel-radius" in str(answer)
