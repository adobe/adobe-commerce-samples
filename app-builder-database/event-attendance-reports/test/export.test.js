/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const assert = require("node:assert/strict");
const { Readable, Writable } = require("node:stream");
const { finished } = require("node:stream/promises");
const test = require("node:test");
const { streamCsv, createCsvExport } = require("../lib/export");
const { CLEANUP_WARNINGS } = require("../lib/constants");

function createExportFixture(records) {
  const calls = {};
  const cursor = {
    project(value) {
      calls.projection = value;
      return this;
    },
    batchSize(value) {
      calls.batchSize = value;
      return this;
    },
    stream: () => Readable.from(records),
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
    aggregate(pipeline) {
      calls.pipeline = pipeline;
      return cursor;
    },
  };
  let csv = "";
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      csv += chunk.toString();
      callback();
    },
  });
  return { calls, collection, cursor, destination, csv: () => csv };
}

test("registration CSV exports all rows, with safe encoding and cursor cleanup", async () => {
  const fixture = createExportFixture(
    Array.from({ length: 12 }, () => ({
      session: '=SUM(1,2)"',
      attendeeId: "synthetic-00001",
      registeredAt: "2026-01-01T09:00:00.000Z",
      checkedIn: true,
    })),
  );
  const result = await streamCsv(
    fixture.collection,
    "Team Conference",
    fixture.destination,
  );
  assert.deepEqual(fixture.calls.filter, { event: "Team Conference" });
  assert.equal(fixture.calls.batchSize, 2);
  assert.equal(result.rows, 12);
  assert.equal(result.bytes, Buffer.byteLength(fixture.csv()));
  assert.equal(fixture.csv().trim().split("\r\n").length, 13);
  assert.ok(fixture.csv().includes('"\'=SUM(1,2)"""'));
  assert.equal(fixture.calls.closed, true);
});

test("summary CSV aggregates sessions rather than exporting individual attendees", async () => {
  const fixture = createExportFixture([
    {
      session: "keynote",
      registrations: 2,
      checkIns: 1,
      noShows: 1,
      attendanceRate: 50,
    },
  ]);
  const result = await streamCsv(
    fixture.collection,
    "Team Conference",
    fixture.destination,
    { type: "summary" },
  );
  assert.equal(fixture.calls.filter, undefined);
  assert.deepEqual(fixture.calls.pipeline[0], {
    $match: { event: "Team Conference" },
  });
  assert.ok(fixture.calls.pipeline.every((stage) => !stage.$limit));
  assert.equal(result.rows, 1);
  assert.equal(
    fixture.csv(),
    'session,registrations,checkIns,noShows,attendanceRate\r\n"keynote","2","1","1","50"\r\n',
  );
  assert.equal(fixture.calls.closed, true);
});

test("empty events still export the appropriate CSV header", async () => {
  await Promise.all(
    ["registrations", "summary"].map(async (type) => {
      const fixture = createExportFixture([]);
      const result = await streamCsv(
        fixture.collection,
        "Empty event",
        fixture.destination,
        { type },
      );
      assert.equal(result.rows, 0);
      assert.equal(fixture.csv().trim().split("\r\n").length, 1);
      assert.ok(
        fixture
          .csv()
          .startsWith(
            type === "summary"
              ? "session,registrations,"
              : "session,attendeeId,",
          ),
      );
      assert.equal(fixture.calls.closed, true);
    }),
  );
});

test("destination failure is preserved even if cursor cleanup also fails", async (t) => {
  const warning = t.mock.method(console, "warn", () => undefined);
  const fixture = createExportFixture([{ session: "keynote" }]);
  t.mock.method(fixture.cursor, "close", () => {
    fixture.calls.closed = true;
    return Promise.reject(new Error("Private cursor cleanup details"));
  });
  const destination = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error("Upload failed"));
    },
  });
  await assert.rejects(
    streamCsv(fixture.collection, "Team Conference", destination),
    { message: "Upload failed" },
  );
  assert.equal(fixture.calls.closed, true);
  assert.deepEqual(warning.mock.calls[0].arguments, [
    CLEANUP_WARNINGS.DATABASE_CLOSE,
  ]);
});

test("failed export deletion logs a safe warning without replacing the export error", async (t) => {
  const warning = t.mock.method(console, "warn", () => undefined);
  const failure = new Error("Download link creation failed");
  const files = {
    write(_path, stream) {
      stream.resume();
      return finished(stream);
    },
    generatePresignURL: () => Promise.reject(failure),
    delete: t.mock.fn(() =>
      Promise.reject(new Error("Private storage cleanup details")),
    ),
  };
  t.mock.method(require("@adobe/aio-lib-files"), "init", () =>
    Promise.resolve(files),
  );
  const fixture = createExportFixture([]);
  await assert.rejects(
    createCsvExport(fixture.collection, "Team Conference"),
    (error) => error === failure,
  );
  assert.equal(files.delete.mock.callCount(), 1);
  assert.deepEqual(warning.mock.calls[0].arguments, [
    CLEANUP_WARNINGS.EXPORT_DELETE,
  ]);
});
