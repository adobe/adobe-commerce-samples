/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
const { closeResource } = require("./cleanup");
const { SESSIONS } = require("./constants");

const PAGE_SIZE = 5;
const PROJECTION = {
  _id: 0,
  session: 1,
  attendeeId: 1,
  registeredAt: 1,
  checkedIn: 1,
};

// Stable registration IDs let repeated generation preserve existing records.
async function generateData(collection, event, size) {
  const writes = Array.from({ length: size }, (_, i) => {
    const sessionIndex = i % SESSIONS.length;
    const round = Math.floor(i / SESSIONS.length);
    const identity = {
      event,
      session: SESSIONS[sessionIndex],
      attendeeId: `synthetic-${String(round + 1).padStart(5, "0")}`,
    };
    return {
      updateOne: {
        filter: identity,
        update: {
          $setOnInsert: {
            ...identity,
            registeredAt: new Date(Date.UTC(2026, 0, 1, 9) + i * 60_000).toISOString(),
            checkedIn: sessionIndex === 0 || (sessionIndex === 1 && round === 0),
          },
        },
        upsert: true,
      },
    };
  });
  for (let offset = 0; offset < writes.length; offset += 3) {
    // biome-ignore lint/performance/noAwaitInLoops: Stop subsequent batches on failure and avoid concurrent writes.
    await collection.bulkWrite(writes.slice(offset, offset + 3), {
      ordered: true,
    });
  }
  return {
    event,
    size,
    exampleWrite: writes[0],
    message: `Ensured at least ${size} synthetic registrations for ${event}. Existing rows were preserved.`,
  };
}

function buildReportPipeline(event, insight = "sessions") {
  const checkIns = { $sum: { $cond: [{ $eq: ["$checkedIn", true] }, 1, 0] } };
  const pipelines = {
    overview: [
      {
        $group: {
          _id: "$attendeeId",
          registrations: { $sum: 1 },
          checkIns,
        },
      },
      {
        $group: {
          _id: null,
          uniqueAttendees: { $sum: 1 },
          registrations: { $sum: "$registrations" },
          checkIns: { $sum: "$checkIns" },
        },
      },
      {
        $project: { _id: 0, uniqueAttendees: 1, registrations: 1, checkIns: 1 },
      },
    ],
    sessions: [
      { $group: { _id: "$session", registrations: { $sum: 1 }, checkIns } },
      {
        $project: {
          _id: 0,
          session: "$_id",
          registrations: 1,
          checkIns: 1,
          noShows: { $subtract: ["$registrations", "$checkIns"] },
          attendanceRate: {
            $multiply: [{ $divide: ["$checkIns", "$registrations"] }, 100],
          },
        },
      },
      { $sort: { checkIns: -1, session: 1 } },
    ],
    popular: [
      { $group: { _id: "$session", registrations: { $sum: 1 } } },
      { $project: { _id: 0, session: "$_id", registrations: 1 } },
      { $sort: { registrations: -1, session: 1 } },
    ],
    engagement: [
      {
        $group: {
          _id: "$attendeeId",
          registeredSessions: { $sum: 1 },
          attendedSessions: checkIns,
        },
      },
      { $match: { registeredSessions: { $gt: 1 } } },
      {
        $project: {
          _id: 0,
          attendeeId: "$_id",
          registeredSessions: 1,
          attendedSessions: 1,
        },
      },
      { $sort: { attendedSessions: -1, attendeeId: 1 } },
    ],
  };
  return [{ $match: { event } }, ...pipelines[insight]];
}

async function getReport(collection, event, insight) {
  const executedPipeline = [...buildReportPipeline(event, insight), { $limit: 100 }];
  const cursor = collection.aggregate(executedPipeline);
  try {
    return {
      executedPipeline,
      rows: await cursor.toArray(),
      previewLimit: 100,
    };
  } finally {
    await closeResource(cursor);
  }
}

async function listEvents(collection) {
  return { events: (await collection.distinct("event")).sort() };
}

async function inspect(collection, event, page = 1) {
  const cursor = collection
    .find({ event })
    .project(PROJECTION)
    .sort({ session: 1, attendeeId: 1 })
    .skip((page - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE);
  try {
    return {
      projection: PROJECTION,
      rows: await cursor.toArray(),
      total: await collection.countDocuments({ event }),
      page,
      pageSize: PAGE_SIZE,
      indexes: await collection.getIndexes(),
    };
  } finally {
    await closeResource(cursor);
  }
}

module.exports = {
  PROJECTION,
  generateData,
  getReport,
  buildReportPipeline,
  inspect,
  listEvents,
};
