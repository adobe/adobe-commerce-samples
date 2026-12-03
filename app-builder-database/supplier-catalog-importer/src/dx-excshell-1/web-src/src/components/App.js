/*
Copyright 2026 Adobe. All rights reserved.
This file is licensed to you under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License. You may obtain a copy
of the License at http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under
the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
OF ANY KIND, either express or implied. See the License for the specific language
governing permissions and limitations under the License.
*/
import { useState } from "react";
import {
  Button,
  Content,
  defaultTheme,
  Flex,
  Grid,
  Heading,
  InlineAlert,
  Item,
  Picker,
  ProgressCircle,
  Provider,
  StatusLight,
  Switch,
  TabList,
  TabPanels,
  Tabs,
  Text,
  View,
} from "@adobe/react-spectrum";
import { createCatalogApi } from "../api.mjs";
import actions from "../config.json";
import useWorkbench from "../useWorkbench";
import ActivityPanel from "../tutorial/ActivityPanel";
import CatalogWorkspace from "./CatalogWorkspace";
import CodeBlock, { CodeThemeContext } from "./CodeBlock";
import ImportStudio from "./ImportStudio";
import { PENDING_PREVIEW_LIMIT } from "../../../lib/constants";
import seed from "../../../../../data/seed-data.json";

const catalogApi = createCatalogApi(actions);

// Show request progress and feedback consistently during setup and regular catalog use.
function Alerts({ busy, error, notice }) {
  return (
    <>
      {busy && (
        <ProgressCircle
          aria-label="Running database operation"
          isIndeterminate
        />
      )}
      {error && (
        <InlineAlert variant="negative">
          <Heading>Operation needs attention</Heading>
          <Content>{error}</Content>
        </InlineAlert>
      )}
      {notice && (
        <InlineAlert variant="positive">
          <Heading>Workspace updated</Heading>
          <Content>{notice}</Content>
        </InlineAlert>
      )}
    </>
  );
}

// Offer initialization only after a successful readiness check, never after connection failures.
function Welcome({ state }) {
  const { checkingWorkspace, initialized, ready, busy, commands, retry } =
    state;
  return (
    <Flex
      direction="column"
      alignItems="center"
      justifyContent="center"
      minHeight="calc(100vh - 80px)"
      padding={{ base: "size-200", L: "size-400" }}
    >
      <Flex
        direction="column"
        alignItems="center"
        gap="size-250"
        width="100%"
        maxWidth="size-8000"
      >
        <Text>SUPPLY DESK / APP BUILDER DATABASE LAB</Text>
        <Heading level={1}>
          {!ready
            ? "Connect to your workspace"
            : checkingWorkspace
              ? "Opening your workspace"
              : initialized === false
                ? "Set up your supplier catalog"
                : "Connect to your workspace"}
        </Heading>
        {!ready ? (
          <Text>Open this app through Experience Cloud Shell.</Text>
        ) : checkingWorkspace ? (
          <>
            <ProgressCircle
              aria-label="Checking saved workspace setup"
              isIndeterminate
            />
            <Text>
              Checking saved setup so you can pick up where you left off.
            </Text>
          </>
        ) : (
          <>
            {initialized === false && (
              <>
                <Text>
                  A hands-on playground for importing, editing and reviewing
                  products with App Builder Database.
                </Text>
                <View
                  backgroundColor="gray-100"
                  borderWidth="thin"
                  borderColor="gray-300"
                  borderRadius="medium"
                  padding="size-300"
                  width="100%"
                >
                  <Flex direction="column" gap="size-200">
                    <Heading level={2}>Your starting data</Heading>
                    <Text>
                      {seed.suppliers.length} suppliers (
                      {seed.suppliers
                        .map((supplier) => supplier.name)
                        .join(", ")}
                      ) and {seed.catalog.length} sample products in two
                      collections: supplier and catalog.
                    </Text>
                    <Heading level={2}>What initialization does</Heading>
                    <Text>
                      Provisions this workspace database if needed, waits for it
                      to be ready, creates missing collections and unique
                      indexes, then saves the sample data. All actions in the
                      app read and change this workspace database.
                      Initialization never deletes a database.
                    </Text>
                    <Heading level={2}>Continue where you left off</Heading>
                    <Text>
                      Setup is saved in the database, across browsers and
                      sessions for this workspace. Returning opens your existing
                      catalog. Retrying setup preserves your edits and does not
                      restore deleted products.
                    </Text>
                  </Flex>
                </View>
              </>
            )}
            <Alerts {...state} />
            <Button
              variant="accent"
              isDisabled={busy}
              onPress={() =>
                initialized === false ? commands.initializeWorkspace() : retry()
              }
            >
              {initialized === false
                ? busy
                  ? "Provisioning and initializing..."
                  : "Initialize app"
                : "Retry connection"}
            </Button>
          </>
        )}
      </Flex>
    </Flex>
  );
}

// Display the total pending count alongside its bounded SKU preview.
function ReviewQueue({ scan, busy, scanPending }) {
  return (
    <>
      <Heading level={2}>Review queue</Heading>
      <Text>
        Stream through pending products using for await...of. The action counts
        pending products separately, previews up to {PENDING_PREVIEW_LIMIT} SKUs
        fetched through a paged cursor.
      </Text>
      <Button
        variant="accent"
        marginY="size-250"
        isDisabled={busy}
        onPress={scanPending}
      >
        Scan pending reviews
      </Button>
      {scan && (
        <View>
          <Heading level={3}>
            {scan.pendingCount} products awaiting review
          </Heading>
          <Text>Previewed {scan.preview.length} products.</Text>
          <CodeBlock
            code={JSON.stringify(scan, null, 2)}
            label="Pending review scan result"
          />
        </View>
      )}
    </>
  );
}

// Compose catalog views from request state; tutorial rendering lives in its own directory.
function Workbench({ ims, api }) {
  const state = useWorkbench(ims, api);
  const { suppliers, supplierId, products, busy, commands } = state;

  if (!state.ready || state.checkingWorkspace || state.initialized !== true) {
    return <Welcome state={state} />;
  }
  return (
    <View
      padding={{ base: "size-200", L: "size-400" }}
      maxWidth="size-20000"
      marginX="auto"
    >
      <Text>SUPPLY DESK / DATABASE LAB</Text>
      <Heading level={1}>Supplier Catalog Importer</Heading>
      <Text>
        A hands-on catalog operations console. Make a change, see it saved, then
        explore the library calls behind it.
      </Text>
      <View marginY="size-300">
        <Picker
          label="Supplier"
          selectedKey={supplierId}
          isDisabled={busy}
          onSelectionChange={(key) =>
            commands.listProducts({ supplierId: String(key) })
          }
        >
          {suppliers.map((supplier) => (
            <Item key={supplier.supplierId}>{supplier.name}</Item>
          ))}
        </Picker>
      </View>
      <Flex gap="size-200" marginY="size-200" wrap>
        <StatusLight variant="info">{suppliers.length} suppliers</StatusLight>
        <StatusLight variant="info">2 collections</StatusLight>
        <StatusLight variant="info">
          {products.length} products on this page
        </StatusLight>
        <StatusLight variant="notice">
          {products.filter((item) => item.reviewStatus === "pending").length}{" "}
          pending on this page
        </StatusLight>
      </Flex>
      <View marginY="size-200">
        <Alerts {...state} />
      </View>
      <Grid
        columns={{
          base: ["minmax(0, 1fr)"],
          L: ["minmax(0, 3fr)", "minmax(260px, 1fr)"],
        }}
        gap="size-300"
      >
        <View minWidth={0}>
          <Tabs
            aria-label="Catalog learning workspaces"
            defaultSelectedKey="catalog"
            isDisabled={busy}
          >
            <TabList>
              <Item key="catalog">Catalog workspace</Item>
              <Item key="imports">Import studio</Item>
              <Item key="reviews">Review queue</Item>
            </TabList>
            <TabPanels>
              <Item key="catalog">
                <CatalogWorkspace
                  key={supplierId}
                  products={products}
                  product={state.product}
                  setProduct={state.setProduct}
                  saved={state.saved}
                  setSaved={state.setSaved}
                  supplierId={supplierId}
                  offset={state.offset}
                  busy={busy}
                  commands={commands}
                />
              </Item>
              <Item key="imports">
                <ImportStudio
                  key={supplierId}
                  products={products}
                  busy={busy}
                  importCatalog={commands.importCatalog}
                  batchUpdateProduct={commands.batchUpdateProduct}
                />
              </Item>
              <Item key="reviews">
                <ReviewQueue
                  scan={state.scan}
                  busy={busy}
                  scanPending={commands.scanPending}
                />
              </Item>
            </TabPanels>
          </Tabs>
        </View>
        <ActivityPanel history={state.history} />
      </Grid>
    </View>
  );
}

// Read the optional appearance preference without making browser storage a prerequisite.
function preferredTheme() {
  try {
    const saved = localStorage.getItem("supplier-catalog-color-scheme");
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Appearance preferences are optional when browser storage is blocked.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

// Apply Shell locale and a persistent Spectrum theme around the database workbench.
export default function App({ ims, locale = "en-US", api = catalogApi }) {
  const [colorScheme, setColorScheme] = useState(preferredTheme);

  // Theme changes still work when browser storage is unavailable.
  function changeTheme(dark) {
    const next = dark ? "dark" : "light";
    setColorScheme(next);
    try {
      localStorage.setItem("supplier-catalog-color-scheme", next);
    } catch {
      // Persistence is optional.
    }
  }

  return (
    <CodeThemeContext.Provider value={colorScheme}>
      <Provider theme={defaultTheme} colorScheme={colorScheme} locale={locale}>
        <View
          maxWidth="size-20000"
          marginX="auto"
          paddingX="size-400"
          paddingTop="size-200"
        >
          <Flex justifyContent="end">
            <Switch isSelected={colorScheme === "dark"} onChange={changeTheme}>
              Dark theme
            </Switch>
          </Flex>
        </View>
        <Workbench ims={ims} api={api} />
      </Provider>
    </CodeThemeContext.Provider>
  );
}
