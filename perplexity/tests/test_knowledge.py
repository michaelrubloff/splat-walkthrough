from client import Client


def test_lesson_by_tag(configured):
    answer = Client(configured).call("lesson", tag="pixel-radius")
    assert answer["ok"] and "[pixel-radius]" in answer["text"] and "512" in answer["text"]


def test_lesson_unknown(configured):
    answer = Client(configured).call("lesson", tag="pixle-radius")
    assert not answer["ok"] and "pixel-radius" in str(answer)
