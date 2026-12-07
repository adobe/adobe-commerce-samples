/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { Transform, PassThrough } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { randomUUID } = require("node:crypto");
const { PROJECTION, buildReportPipeline } = require("./attendance");
const { closeResource } = require("./cleanup");
const { CLEANUP_WARNINGS } = require("./constants");

const CSV_FIELDS = ["session", "attendeeId", "registeredAt", "checkedIn"];
const SUMMARY_FIELDS = ["session", "registrations", "checkIns", "noShows", "attendanceRate"];
const FORMULA_PREFIX_PATTERN = /^\s*[=+\-@]/;

function escapeCsvCell(value) {
  let text = String(value ?? "");
  // Treat formula-like values as spreadsheet text.
  if (FORMULA_PREFIX_PATTERN.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replaceAll('"', '""')}"`;
}

async function streamCsv(collection, event, destination, options = {}) {
  options.signal?.throwIfAborted();
  const summary = options.type === "summary";
  const fields = summary ? SUMMARY_FIELDS : CSV_FIELDS;
  const cursor = (
    summary
      ? collection.aggregate(buildReportPipeline(event, "sessions"))
      : collection.find({ event }).project(PROJECTION)
  ).batchSize(2);
  const metrics = { rows: 0, bytes: 0 };
  const header = `${fields.join(",")}\r\n`;
  let needsHeader = true;
  const csvTransform = new Transform({
    writableObjectMode: true,
    transform(record, _encoding, callback) {
      try {
        const line = `${needsHeader ? header : ""}${fields.map((field) => escapeCsvCell(record[field])).join(",")}\r\n`;
        needsHeader = false;
        metrics.rows += 1;
        metrics.bytes += Buffer.byteLength(line);
        callback(null, line);
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      if (needsHeader) {
        metrics.bytes += Buffer.byteLength(header);
        this.push(header);
      }
      callback();
    },
  });
  try {
    // Stream records incrementally instead of retaining the full CSV.
    await pipeline(cursor.stream(), csvTransform, destination, {
      signal: options.signal,
    });
    return metrics;
  } finally {
    await closeResource(cursor);
  }
}

// Save the CSV and return a temporary private download link.
async function createCsvExport(collection, event, type = "registrations") {
  const files = await require("@adobe/aio-lib-files").init();
  const filePath = `attendance-exports/${randomUUID()}.csv`;
  const uploadStream = new PassThrough({ highWaterMark: 16_384 });
  const abortController = new AbortController();
  const abortExport = (error) => {
    abortController.abort();
    uploadStream.destroy(error);
    throw error;
  };
  // Capture early stream failures while production and upload settle.
  uploadStream.on("error", () => undefined);
  try {
    // Start production and upload together so a full buffer cannot block startup.
    const uploadPromise = files.write(filePath, uploadStream).catch(abortExport);
    const csvPromise = streamCsv(collection, event, uploadStream, {
      signal: abortController.signal,
      type,
    }).catch(abortExport);
    const results = await Promise.allSettled([csvPromise, uploadPromise]);
    for (const result of results) {
      if (result.status === "rejected") {
        throw result.reason;
      }
    }
    const url = await files.generatePresignURL(filePath, {
      expiryInSeconds: 60,
      permissions: "r",
    });
    return { ...results[0].value, url, expiresInSeconds: 60 };
  } catch (error) {
    uploadStream.destroy();
    try {
      await files.delete(filePath);
    } catch {
      console.warn(CLEANUP_WARNINGS.EXPORT_DELETE);
    }
    throw error;
  }
}

module.exports = { streamCsv, createCsvExport };
