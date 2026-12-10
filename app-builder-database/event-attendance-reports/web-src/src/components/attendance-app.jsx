/*
 * Copyright 2026 Adobe. Licensed under the Apache License, Version 2.0.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  AlertDialog,
  Button,
  ButtonGroup,
  Cell,
  Column,
  Content,
  defaultTheme,
  Dialog,
  DialogContainer,
  DialogTrigger,
  Disclosure,
  DisclosurePanel,
  DisclosureTitle,
  Divider,
  Flex,
  Heading,
  InlineAlert,
  Item,
  Link,
  NumberField,
  Picker,
  ProgressCircle,
  Provider,
  Row,
  TableBody,
  TableHeader,
  TableView,
  Text,
  TextField,
  View,
  Well,
} from "@adobe/react-spectrum";
import { createApi } from "../api.mjs";
import actions from "../config.json";
import {
  initialWorkspaceState,
  workspaceReducer,
} from "../workspace-state.mjs";

const INSIGHTS = [
  {
    id: "overview",
    name: "Event overview",
  },
  {
    id: "sessions",
    name: "Session attendance",
  },
  {
    id: "popular",
    name: "Most popular sessions",
  },
  {
    id: "engagement",
    name: "Attendee engagement",
  },
];

const COLUMN_NAMES = {
  registrationNumber: "Row",
  session: "Session",
  attendeeId: "Attendee",
  registeredAt: "Registered at (UTC)",
  checkedIn: "Checked in",
  registrations: "Registrations",
  uniqueAttendees: "Distinct attendees",
  checkIns: "Check-ins",
  noShows: "No-shows",
  attendanceRate: "Attendance rate (%)",
  registeredSessions: "Registered sessions",
  attendedSessions: "Attended sessions",
};

const SETUP_CODE = `// Prepare demo: check status and request provisioning when needed.
const { provisioning } = await getProvisioningStatus(database);
if (["NOT_PROVISIONED", "DELETED", "FAILED", "REJECTED"].includes(provisioning)) {
  await database.provisionRequest();
}
// The browser polls status until provisioning completes.

// Once ready, collection setup creates any missing collection.
const name = "demo_event_attendance";
const collections = await client.listCollections();
if (!collections.some((entry) => entry.name === name)) {
  await client.createCollection(name);
}
const collection = client.collection(name);
await collection.createIndex(
  { event: 1, session: 1, attendeeId: 1 },
  { name: "unique_registration", unique: true }
);
await collection.createIndex(
  { event: 1, session: 1 },
  { name: "event_sessions" }
);

// Each action closes its database client in finally.`;

const RESET_CODE = `const name = "demo_event_attendance";
const collections = await client.listCollections();
if (collections.some((entry) => entry.name === name)) {
  await client.collection(name).drop(); // Removes all demo registrations.
}
await initializeCollection(client); // Recreates the collection and both indexes.
// The database is ready for generating new event data.
// The action closes its database client in finally.`;

function CodeBlock({ children, label }) {
  return (
    <View
      backgroundColor="gray-100"
      minWidth={0}
      width="100%"
      padding="size-200"
      borderRadius="medium"
      overflow="auto"
      maxHeight="size-3600">
      <section aria-label={label}>
        <pre>
          <code>
            {typeof children === "string"
              ? children
              : JSON.stringify(children, null, 2)}
          </code>
        </pre>
      </section>
    </View>
  );
}

function DatabaseDetails({ children, code, completed, title }) {
  if (!completed) {
    return null;
  }
  return (
    <Disclosure defaultExpanded={false}>
      <DisclosureTitle>{title}</DisclosureTitle>
      <DisclosurePanel>
        <Flex direction="column" gap="size-150">
          <Text>{children}</Text>
          {code && <CodeBlock label={title}>{code}</CodeBlock>}
        </Flex>
      </DisclosurePanel>
    </Disclosure>
  );
}

function SectionHeading({ children }) {
  return (
    <View
      backgroundColor="gray-200"
      borderColor="gray-300"
      borderWidth="thin"
      borderRadius="medium"
      paddingX="size-250"
      paddingY="size-150">
      <Heading level={2} margin={0}>
        {children}
      </Heading>
    </View>
  );
}

function WorkspaceDetails({ state }) {
  const reset = state.completedOperation === "reset";
  return (
    <DatabaseDetails
      key={state.completedOperation}
      code={reset ? RESET_CODE : SETUP_CODE}
      completed={state.completedOperation}
      title={
        reset ? "How demo data was reset" : "How the database was prepared"
      }>
      {reset
        ? "Reset dropped demo_event_attendance, removing every demo registration, then recreated the collection and its indexes. The workspace database was preserved and is ready for generating new event data."
        : "Setup checked provisioning status, requested a database when needed, then ensured demo_event_attendance and its indexes existed. A unique index on event + session + attendeeId prevents duplicate registrations. Existing registrations were preserved."}
    </DatabaseDetails>
  );
}

const keepProgressOpen = () => undefined;

function RequestProgress({ operation }) {
  let label = "Running database operation...";
  if (operation === "prepare") {
    label = "Preparing demo...";
  } else if (operation === "reset") {
    label = "Resetting demo data...";
  }
  return (
    <DialogContainer
      type="fullscreenTakeover"
      isDismissable={false}
      isKeyboardDismissDisabled
      onDismiss={keepProgressOpen}>
      {operation && (
        <Dialog aria-label={label}>
          <Content>
            <Flex
              direction="column"
              gap="size-250"
              alignItems="center"
              justifyContent="center"
              height="100%"
              role="status"
              aria-live="polite">
              <ProgressCircle aria-label={label} isIndeterminate size="L" />
              <Text>{label}</Text>
            </Flex>
          </Content>
        </Dialog>
      )}
    </DialogContainer>
  );
}

function GenerationDetails({ result }) {
  const code = result
    ? `// One example from generation for ${JSON.stringify(result.event)}.
const exampleUpsert = ${JSON.stringify(result.exampleWrite, null, 2)};
// The complete request generates ${result.size} upserts, in batches of at most 3.
const batch = [exampleUpsert]; // One representative operation from those batches.
await collection.bulkWrite(batch, { ordered: true });
// Each batch contains operations shaped like exampleUpsert.
// $setOnInsert only fills missing registrations; existing records stay unchanged.`
    : null;
  return (
    <>
      {result && (
        <Text>
          Generated event: {result.event} / target: {result.size} registrations.
        </Text>
      )}
      <DatabaseDetails
        code={code}
        completed={result}
        title="How event data was generated">
        Generation creates synthetic registration documents and writes ordered
        bulkWrite batches of at most three upserts. The unique
        event/session/attendee combination identifies each registration.
        $setOnInsert preserves existing rows. The snippet shows an example of
        the write operation from the completed request.
      </DatabaseDetails>
    </>
  );
}

function BrowsingDetails({ records, event }) {
  const code = records
    ? `const filter = { event: ${JSON.stringify(event)} };
const cursor = collection.find(filter)
  .project(${JSON.stringify(records.projection)})
  .sort({ session: 1, attendeeId: 1 })
  .skip(${(records.page - 1) * records.pageSize}) // Page ${records.page}
  .limit(${records.pageSize});
try {
  const rows = await cursor.toArray();
  const total = await collection.countDocuments(filter);
  const indexes = await collection.getIndexes();
} finally {
  await cursor.close();
}`
    : null;
  return (
    <DatabaseDetails
      code={code}
      completed={records}
      title="How registrations were retrieved">
      Browsing discovers stored event names with distinct("event"), then uses
      find with field projection, a stable session/attendee sort, skip and
      limit(5) for pagination. countDocuments supplies the total. These reads do
      not modify stored data. The snippet shows the query for the displayed
      page.
    </DatabaseDetails>
  );
}

function formatCell(key, value) {
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  return key === "attendanceRate"
    ? Number(value).toFixed(1)
    : String(value ?? "");
}

function ResultsTable({ rows, label, emptyMessage, rowOffset }) {
  if (!rows.length) {
    return <Text>{emptyMessage}</Text>;
  }
  const displayedRows = Number.isInteger(rowOffset)
    ? rows.map((row, index) => ({
        registrationNumber: rowOffset + index + 1,
        ...row,
      }))
    : rows;
  const fields = Object.keys(displayedRows[0]);
  const priority = [
    "registrationNumber",
    "session",
    "attendeeId",
    "checkedIn",
    "registeredAt",
  ];
  const orderedFields = [
    ...priority.filter((field) => fields.includes(field)),
    ...fields.filter((field) => !priority.includes(field)),
  ];
  const columns = orderedFields.map((key) => ({
    key,
    name: COLUMN_NAMES[key] || key,
  }));
  const items = displayedRows.map((value) => ({
    id: JSON.stringify(value),
    value,
  }));
  return (
    <TableView aria-label={label} width="100%" minWidth={0} height="size-3600">
      <TableHeader columns={columns}>
        {(column) => <Column>{column.name}</Column>}
      </TableHeader>
      <TableBody items={items}>
        {(item) => (
          <Row>{(key) => <Cell>{formatCell(key, item.value[key])}</Cell>}</Row>
        )}
      </TableBody>
    </TableView>
  );
}

function RegistrationRange({ records }) {
  if (!records.rows.length) {
    return null;
  }
  const first = (records.page - 1) * records.pageSize + 1;
  const last = first + records.rows.length - 1;
  return (
    <Text>
      Showing rows {first} - {last} of {records.total}. Row numbers are display
      positions, not attendee IDs.
    </Text>
  );
}

function EventPicker({
  label,
  events,
  selectedKey,
  onSelectionChange,
  isDisabled,
}) {
  return (
    <Picker
      label={label}
      selectedKey={selectedKey || null}
      onSelectionChange={onSelectionChange}
      isDisabled={isDisabled || !events.length}
      placeholder="Generate event data first"
      width="size-3000">
      {events.map((event) => (
        <Item key={event}>{event}</Item>
      ))}
    </Picker>
  );
}

function ReadyDialog({ isOpen, onDismiss }) {
  return (
    <DialogContainer onDismiss={onDismiss}>
      {isOpen && (
        <AlertDialog
          title="Demo ready"
          variant="confirmation"
          primaryActionLabel="Continue"
          onPrimaryAction={onDismiss}>
          Your database, attendance collection and indexes are ready. You can
          now generate event data, view insights and create CSV downloads.
        </AlertDialog>
      )}
    </DialogContainer>
  );
}

export default function AttendanceApp({ context }) {
  const [eventName, setEventName] = useState("");
  const [size, setSize] = useState(15);
  const [events, setEvents] = useState([]);
  const [dataEvent, setDataEvent] = useState("");
  const [insightEvent, setInsightEvent] = useState("");
  const [exportEvent, setExportEvent] = useState("");
  const [insight, setInsight] = useState("sessions");
  const [exportType, setExportType] = useState("registrations");
  const [records, setRecords] = useState(null);
  const [generation, setGeneration] = useState(null);
  const [report, setReport] = useState(null);
  const [download, setDownload] = useState(null);
  const [activeOperation, setActiveOperation] = useState(null);
  const [workspace, dispatchWorkspace] = useReducer(
    workspaceReducer,
    initialWorkspaceState,
  );
  const busy = activeOperation !== null;
  const initialized = workspace.phase === "ready";
  const [showReadyDialog, setShowReadyDialog] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const requestController = useRef(null);
  const requestDisabled = busy || !context.token || !context.org;
  const lessonsDisabled = requestDisabled || !initialized;
  useEffect(() => () => requestController.current?.abort(), []);

  const perform = useCallback(
    async (operation, operationName = "request") => {
      if (requestController.current) {
        return;
      }
      const controller = new AbortController();
      requestController.current = controller;
      setActiveOperation(operationName);
      dispatchWorkspace({ type: "start", operation: operationName });
      setError("");
      setMessage("");
      try {
        await operation(createApi(context, actions), controller.signal);
        dispatchWorkspace({ type: "complete", operation: operationName });
      } catch (failure) {
        dispatchWorkspace({ type: "fail", operation: operationName });
        setMessage("");
        setError(
          failure.name === "AbortError"
            ? "Request cancelled. The server action may still finish. Refresh event data or retry setup to check the result."
            : failure.message,
        );
      } finally {
        requestController.current = null;
        setActiveOperation(null);
      }
    },
    [context],
  );

  const loadEvents = async (api, signal, preferred = "") => {
    const result = await api.events({}, signal);
    setEvents(result.events);
    const choose = (current) => {
      if (result.events.includes(preferred)) {
        return preferred;
      }
      return result.events.includes(current) ? current : result.events[0] || "";
    };
    setDataEvent(choose);
    setInsightEvent(choose);
    setExportEvent(choose);
    return choose(dataEvent);
  };

  const clearResults = () => {
    setRecords(null);
    setReport(null);
    setDownload(null);
  };

  const initializeDemo = () =>
    perform(async (api, signal) => {
      setGeneration(null);
      clearResults();
      setMessage(
        "Preparing the database. First-time setup can take a few minutes.",
      );
      await api.initialize({}, signal);
      const selected = await loadEvents(api, signal);
      if (selected) {
        setRecords(await api.inspect({ event: selected }, signal));
      }
      setMessage("");
      setShowReadyDialog(true);
    }, "prepare");

  const resetDemo = () =>
    perform(async (api, signal) => {
      setGeneration(null);
      clearResults();
      setEvents([]);
      setDataEvent("");
      setInsightEvent("");
      setExportEvent("");
      const result = await api.reset({}, signal);
      setMessage(result.message);
    }, "reset");

  const generateData = () =>
    perform(async (api, signal) => {
      clearResults();
      setGeneration(null);
      const result = await api.generateData({ event: eventName, size }, signal);
      setGeneration(result);
      await loadEvents(api, signal, result.event);
      setRecords(await api.inspect({ event: result.event }, signal));
      setMessage(result.message);
    });

  const refreshData = () =>
    perform(async (api, signal) => {
      clearResults();
      const selected = await loadEvents(api, signal);
      if (selected) {
        setRecords(await api.inspect({ event: selected }, signal));
      }
      setMessage(
        selected
          ? `Showing registrations for ${selected}.`
          : "No events yet. Generate fictional event data below.",
      );
    });

  const showRecords = useCallback(
    (event, page = 1) =>
      perform(async (api, signal) => {
        setDataEvent(String(event));
        setRecords(null);
        setRecords(await api.inspect({ event: String(event), page }, signal));
      }),
    [perform],
  );
  const previousPage = useCallback(
    () => showRecords(dataEvent, records.page - 1),
    [dataEvent, records, showRecords],
  );
  const nextPage = useCallback(
    () => showRecords(dataEvent, records.page + 1),
    [dataEvent, records, showRecords],
  );
  const dismissReadyDialog = useCallback(() => setShowReadyDialog(false), []);
  const selectInsightEvent = useCallback((key) => {
    setInsightEvent(String(key));
    setReport(null);
  }, []);
  const selectInsight = useCallback((key) => {
    setInsight(String(key));
    setReport(null);
  }, []);
  const selectExportEvent = useCallback((key) => {
    setExportEvent(String(key));
    setDownload(null);
  }, []);
  const selectExportType = useCallback((key) => {
    setExportType(String(key));
    setDownload(null);
  }, []);

  const runInsight = () =>
    perform(async (api, signal) => {
      setReport(null);
      setReport(await api.report({ event: insightEvent, insight }, signal));
      setMessage(`Insight ready for ${insightEvent}.`);
    });

  const createExport = () =>
    perform(async (api, signal) => {
      setDownload(null);
      setDownload(
        await api.export({ event: exportEvent, type: exportType }, signal),
      );
      setMessage(`CSV ready for ${exportEvent}.`);
    });

  const selectedInsight = INSIGHTS.find((entry) => entry.id === insight);
  const pageCount = records
    ? Math.max(1, Math.ceil(records.total / records.pageSize))
    : 1;
  return (
    <Provider
      theme={defaultTheme}
      locale={context.locale?.replace("_", "-")}
      colorScheme="light">
      <RequestProgress operation={activeOperation} />
      <ReadyDialog isOpen={showReadyDialog} onDismiss={dismissReadyDialog} />
      <View
        width="100%"
        maxWidth="size-16000"
        marginX="auto"
        padding="size-400">
        <Flex direction="column" gap="size-250" minWidth={0}>
          <Text>APP BUILDER DATABASE / EVENT ATTENDANCE LAB</Text>
          <Heading level={1}>Explore event attendance</Heading>
          <Content>
            Create fictional registrations, understand attendance and download
            event reports. Each section explains the database work behind the
            result.
          </Content>
          <Well>
            <Heading level={2}>The data model</Heading>
            <Text>
              An event contains sessions. Each stored row is one attendee&apos;s
              registration for one session: event, session, attendeeId,
              registeredAt and checkedIn. The same attendee can register for
              multiple sessions. A registration is not proof of attendance.
            </Text>
            <CodeBlock label="Sample registration (JSON with comments)">
              {`{
  "event": "Team Conference", // Event this registration belongs to
  "session": "keynote", // Session the attendee registered for
  "attendeeId": "synthetic-00001", // Attendee identifier; can appear in multiple sessions
  "registeredAt": "2026-01-01T09:00:00.000Z", // Registration time as a UTC ISO string
  "checkedIn": true // Whether the attendee checked in for this session
}`}
            </CodeBlock>
            <Text>
              The database also assigns _id, a unique identifier for each stored
              registration. The combination of event, session and attendeeId
              must be unique.
            </Text>
          </Well>

          {(error || context.error) && (
            <InlineAlert variant="negative">
              <Heading>Operation could not complete</Heading>
              <Content>{error || context.error}</Content>
            </InlineAlert>
          )}
          <View role="status" aria-live="polite">
            <Text>{message}</Text>
          </View>

          <SectionHeading>0 / Prepare your demo</SectionHeading>
          <Content>
            Set up this workspace before generating data. Setup preserves
            existing registrations. To start fresh, reset all of this app&apos;s
            demo events and registrations.
          </Content>
          {workspace.phase === "unprepared" && (
            <Text>Setup required before using the sections below.</Text>
          )}
          <ButtonGroup>
            <Button
              variant="accent"
              isDisabled={requestDisabled || initialized}
              onPress={initializeDemo}>
              Prepare demo
            </Button>
            <DialogTrigger>
              <Button variant="negative" isDisabled={lessonsDisabled}>
                Reset demo data
              </Button>
              <AlertDialog
                title="Delete all demo event data?"
                variant="destructive"
                primaryActionLabel="Delete demo data and start fresh"
                cancelLabel="Cancel"
                onPrimaryAction={resetDemo}>
                This deletes every registration in demo_event_attendance and
                recreates that collection and its indexes. It affects all demo
                events in this workspace, not other collections. This cannot be
                undone. Previously exported CSV files are not deleted.
              </AlertDialog>
            </DialogTrigger>
          </ButtonGroup>
          <WorkspaceDetails state={workspace} />

          <Divider />
          <SectionHeading>1 / Generate event data</SectionHeading>
          <Content>
            Name an event, such as Team Conference, and generate fictional
            registrations across keynote, lab and panel sessions. An event name
            simply separates one event&apos;s records from another&apos;s; there
            are no special predefined events.
          </Content>
          <Flex gap="size-200" wrap alignItems="end">
            <TextField
              label="Event name"
              value={eventName}
              onChange={setEventName}
              isRequired
              maxLength={80}
              isDisabled={lessonsDisabled}
              width="size-3600"
            />
            <NumberField
              label="Target registrations"
              value={size}
              onChange={setSize}
              minValue={1}
              maxValue={100}
              step={1}
              isDisabled={lessonsDisabled}
            />
            <Button
              variant="accent"
              isDisabled={
                lessonsDisabled ||
                !eventName.trim() ||
                !Number.isInteger(size) ||
                size < 1 ||
                size > 100
              }
              onPress={generateData}>
              Generate event data
            </Button>
          </Flex>
          <GenerationDetails result={generation} />

          <Divider />
          <SectionHeading>2 / Browse event registrations</SectionHeading>
          <Flex gap="size-200" wrap alignItems="end">
            <EventPicker
              label="Event"
              events={events}
              selectedKey={dataEvent}
              onSelectionChange={showRecords}
              isDisabled={lessonsDisabled}
            />
            <Button
              variant="secondary"
              isDisabled={lessonsDisabled}
              onPress={refreshData}>
              Refresh event data
            </Button>
          </Flex>
          {records ? (
            <>
              <Heading level={3}>Registrations for {dataEvent}</Heading>
              <ResultsTable
                rows={records.rows}
                rowOffset={(records.page - 1) * records.pageSize}
                label="Event registrations"
                emptyMessage="No registrations on this page. Refresh event data to check for changes."
              />
              <Flex gap="size-200" wrap alignItems="center">
                <Button
                  variant="secondary"
                  isDisabled={lessonsDisabled || records.page <= 1}
                  onPress={previousPage}>
                  Previous
                </Button>
                <Text>
                  Page {records.page} of {pageCount} / {records.total}{" "}
                  registrations / 5 per page
                </Text>
                <Button
                  variant="secondary"
                  isDisabled={lessonsDisabled || records.page >= pageCount}
                  onPress={nextPage}>
                  Next
                </Button>
              </Flex>
              <RegistrationRange records={records} />
            </>
          ) : (
            <Text>
              {events.length
                ? "Select an event or refresh to view its registrations."
                : "No event data loaded. Prepare the demo, then generate an event."}
            </Text>
          )}
          <BrowsingDetails records={records} event={dataEvent} />

          <Divider />
          <SectionHeading>3 / Understand event attendance</SectionHeading>
          <Content>
            Select an event and the business question you want to answer.
          </Content>
          <Flex gap="size-200" wrap alignItems="end">
            <EventPicker
              label="Event"
              events={events}
              selectedKey={insightEvent}
              onSelectionChange={selectInsightEvent}
              isDisabled={lessonsDisabled}
            />
            <Picker
              label="Attendance insight"
              selectedKey={insight}
              onSelectionChange={selectInsight}
              isDisabled={lessonsDisabled}
              width="size-3000">
              {INSIGHTS.map((entry) => (
                <Item key={entry.id}>{entry.name}</Item>
              ))}
            </Picker>
            <Button
              variant="accent"
              isDisabled={lessonsDisabled || !insightEvent}
              onPress={runInsight}>
              View insight
            </Button>
          </Flex>
          {report && (
            <>
              <Heading level={3}>
                {selectedInsight.name} / {insightEvent}
              </Heading>
              <ResultsTable
                rows={report.rows}
                label={selectedInsight.name}
                emptyMessage="No matching results. This event may be empty, or no attendees registered for multiple sessions."
              />
              <Text>
                Showing up to {report.previewLimit} result rows. Totals include
                all registrations for the selected event.
              </Text>
            </>
          )}
          <DatabaseDetails
            code={report?.executedPipeline}
            completed={report}
            title="How this insight was calculated">
            Each insight runs a read-only aggregation filtered by event. $group
            counts registrations and check-ins; grouping by attendee first
            counts distinct attendees. Session attendance calculates no-shows
            and percentages. Popularity sorts by registration count, while
            engagement filters attendees with multiple sessions. The executed
            pipeline is shown below. No summary documents are stored.
          </DatabaseDetails>

          <Divider />
          <SectionHeading>4 / Export event data</SectionHeading>
          <Content>
            Choose an event and what to download. Registrations contains one row
            per attendee/session registration. Attendance summary contains one
            row per session, including counts and attendance rate (%).
          </Content>
          <Flex gap="size-200" wrap alignItems="end">
            <EventPicker
              label="Export event"
              events={events}
              selectedKey={exportEvent}
              onSelectionChange={selectExportEvent}
              isDisabled={lessonsDisabled}
            />
            <Picker
              label="Export contents"
              selectedKey={exportType}
              onSelectionChange={selectExportType}
              isDisabled={lessonsDisabled}
              width="size-3000">
              <Item key="registrations">Individual registrations</Item>
              <Item key="summary">Session attendance summary</Item>
            </Picker>
            <Button
              variant="accent"
              isDisabled={lessonsDisabled || !exportEvent}
              onPress={createExport}>
              Create CSV download
            </Button>
          </Flex>
          {download && (
            <Well>
              <Flex direction="column" gap="size-150">
                <Link>
                  <a href={download.url} rel="noreferrer" target="_blank">
                    Download CSV for {exportEvent}
                  </a>
                </Link>
                <Text>
                  {download.rows} data rows. The private link expires after 60
                  seconds; create another download if it expires.
                </Text>
              </Flex>
            </Well>
          )}
          <DatabaseDetails
            completed={download}
            title="How the CSV export was created">
            Registrations uses find(event) with field projection; the summary
            uses the session-attendance aggregation. Both read through a cursor
            in batches of two and encode CSV incrementally. Files storage
            receives the CSV, and the action returns a private, read-only
            download URL. No database rows are changed and the complete CSV is
            not accumulated in memory. Link expiry does not delete the exported
            file.
          </DatabaseDetails>
        </Flex>
      </View>
    </Provider>
  );
}
