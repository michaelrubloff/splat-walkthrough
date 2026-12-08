import { test } from "node:test";
import assert from "node:assert/strict";
import { enginePathFor } from "../src/page/enginePath.ts";

test("enginePathFor returns radix only when ENGINE_KIND is radix", () => {
  assert.equal(enginePathFor({ ENGINE_KIND: "radix" }), "radix");
  assert.equal(enginePathFor({}), "spark");
  assert.equal(enginePathFor({ ENGINE_KIND: "other" }), "spark");
  assert.equal(enginePathFor({ ENGINE_KIND: "spark" }), "spark");
  assert.equal(enginePathFor({ ENGINE_KIND: 123 }), "spark");
  assert.equal(enginePathFor(null), "spark");
  assert.equal(enginePathFor(undefined), "spark");
  assert.equal(enginePathFor("radix"), "spark");
});
