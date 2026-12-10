/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const assert = require("node:assert/strict");
const test = require("node:test");
const {
  validateEvent,
  validateInsight,
  validateSize,
  validatePage,
  validateExportType,
} = require("../lib/validation");
const {
  generateData,
  inspect,
  listEvents,
  getReport,
} = require("../lib/attendance");
const { COLLECTION } = require("../lib/constants");
const { resetCollection } = require("../lib/workspace");

test("custom event names and bounded inputs are validated before querying", () => {
  assert.equal(
    validateEvent("  Team Conference 2026  "),
    "Team Conference 2026",
  );
  assert.equal(validateEvent("Team Conference / Q&A"), "Team Conference / Q&A");
  assert.equal(validateEvent("$bad"), "$bad");
  for (const event of [
    undefined,
    "",
    " ",
    { $ne: null },
    ["Conference"],
    "x".repeat(81),
  ]) {
    assert.throws(() => validateEvent(event), { statusCode: 400 });
  }
  for (const size of [0, 101, 2.5, "15"]) {
    assert.throws(() => validateSize(size), { statusCode: 400 });
  }
  assert.equal(validateSize(100), 100);
  assert.equal(validatePage("2"), 2);
  for (const page of [0, -1, "1.5", "2x", {}, [], true, null, 100_000]) {
    assert.throws(() => validatePage(page), { statusCode: 400 });
  }
  assert.throws(() => validateInsight("stage-1"), { statusCode: 400 });
  assert.throws(() => validateExportType("unknown"), { statusCode: 400 });
});

test("generation supports pagination-sized fixtures without duplicates or replacing records", async () => {
  const documents = new Map();
  const batches = [];
  let firstWrite;
  const collection = {
    bulkWrite(writes, options) {
      batches.push(writes.length);
      firstWrite ||= writes[0];
      assert.equal(options.ordered, true);
      for (const { updateOne } of writes) {
        assert.equal(updateOne.upsert, true);
        const key = JSON.stringify(updateOne.filter);
        if (!documents.has(key)) {
          documents.set(key, { ...updateOne.update.$setOnInsert });
        }
      }
      return Promise.resolve();
    },
  };
  const generated = await generateData(collection, "Team Conference", 15);
  assert.equal(generated.event, "Team Conference");
  assert.equal(generated.size, 15);
  assert.deepEqual(generated.exampleWrite, firstWrite);
  assert.equal(documents.size, 15);
  const first = documents.values().next().value;
  first.checkedIn = false;
  await generateData(collection, "Team Conference", 15);
  await generateData(collection, "Team Conference", 5);
  assert.equal(documents.size, 15);
  assert.equal(first.checkedIn, false);
  await generateData(collection, "Other Conference", 5);
  assert.equal(documents.size, 20);
  assert.ok(batches.every((size) => size <= 3));
});

test("browse reads only the selected event and returns five sorted records per page", async () => {
  const calls = {};
  const documents = Array.from({ length: 12 }, (_, i) => ({
    attendeeId: `attendee-${i}`,
  }));
  const cursor = {
    project(value) {
      calls.projection = value;
      return this;
    },
    sort(value) {
      calls.sort = value;
      return this;
    },
    skip(value) {
      calls.skip = value;
      return this;
    },
    limit(value) {
      calls.limit = value;
      return this;
    },
    toArray() {
      return Promise.resolve(
        documents.slice(calls.skip, calls.skip + calls.limit),
      );
    },
    close() {
      calls.closed = true;
      return Promise.resolve();
    },
  };
  const collection = {
    find(filter) {
      calls.filter = filter;
      return cursor;
    },
    countDocuments(filter) {
      assert.deepEqual(filter, { event: "Team Conference" });
      return Promise.resolve(12);
    },
    getIndexes() {
      return Promise.resolve([{ name: "unique_registration" }]);
    },
  };
  const result = await inspect(collection, "Team Conference", 2);
  assert.deepEqual(calls.filter, { event: "Team Conference" });
  assert.deepEqual(calls.sort, { session: 1, attendeeId: 1 });
  assert.deepEqual(result.rows, documents.slice(5, 10));
  assert.equal(result.total, 12);
  assert.equal(result.page, 2);
  assert.equal(result.pageSize, 5);
  assert.equal(calls.projection._id, 0);
  assert.equal(calls.projection.event, undefined);
  assert.equal(calls.closed, true);
  const last = await inspect(collection, "Team Conference", 3);
  assert.equal(last.rows.length, 2);
});

test("events are discovered from stored records rather than a fixed menu", async () => {
  const result = await listEvents({
    distinct(field) {
      assert.equal(field, "event");
      return Promise.resolve(["Team Conference", "Annual Meetup"]);
    },
  });
  assert.deepEqual(result.events, ["Annual Meetup", "Team Conference"]);
});

test("each insight filters before calculating and limits only the final results", async () => {
  await Promise.all(
    ["overview", "sessions", "popular", "engagement"].map(async (insight) => {
      let closed = false;
      const result = await getReport(
        {
          aggregate(pipeline) {
            assert.deepEqual(pipeline[0], {
              $match: { event: "Team Conference" },
            });
            assert.ok(pipeline.slice(1, -1).some((stage) => stage.$group));
            assert.ok(pipeline.slice(0, -1).every((stage) => !stage.$limit));
            return {
              toArray: () => Promise.resolve([]),
              close: () => {
                closed = true;
                return Promise.resolve();
              },
            };
          },
        },
        "Team Conference",
        insight,
      );
      assert.equal(result.previewLimit, 100);
      assert.equal(closed, true);
    }),
  );
});

test("query failure still closes the report cursor", async () => {
  let closed = false;
  await assert.rejects(
    getReport(
      {
        aggregate: () => ({
          toArray: () => Promise.reject(new Error("Query failed")),
          close: () => {
            closed = true;
            return Promise.resolve();
          },
        }),
      },
      "Team Conference",
      "sessions",
    ),
    { message: "Query failed" },
  );
  assert.equal(closed, true);
});

test("reset drops and recreates only the attendance collection and its indexes", async () => {
  const collections = new Set([COLLECTION, "unrelated_records"]);
  const indexes = [];
  const client = {
    listCollections: () =>
      Promise.resolve([...collections].map((name) => ({ name }))),
    collection(name) {
      assert.equal(name, COLLECTION);
      return {
        drop() {
          collections.delete(name);
          return Promise.resolve();
        },
        createIndex(_key, options) {
          indexes.push(options.name);
          return Promise.resolve();
        },
      };
    },
    createCollection(name) {
      assert.equal(name, COLLECTION);
      collections.add(name);
      return Promise.resolve();
    },
  };
  await resetCollection(client);
  assert.deepEqual(
    [...collections].sort(),
    [COLLECTION, "unrelated_records"].sort(),
  );
  assert.deepEqual(indexes, ["unique_registration", "event_sessions"]);
});

test("reset requires an explicit confirmation before connecting to the database", async () => {
  const { main } = require("../actions/reset");
  await Promise.all(
    [undefined, false, "true"].map(async (confirm) => {
      const result = await main({ __ow_method: "post", confirm });
      assert.equal(result.statusCode, 400);
      assert.ok(result.body.error.startsWith("Confirm"));
    }),
  );
  assert.equal(
    (await main({ __ow_method: "get", confirm: true })).statusCode,
    405,
  );
});
