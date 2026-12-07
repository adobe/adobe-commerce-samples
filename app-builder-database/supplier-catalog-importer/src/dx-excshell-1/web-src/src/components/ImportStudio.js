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
  Flex,
  Heading,
  InlineAlert,
  NumberField,
  Text,
  TextArea,
  View,
} from "@adobe/react-spectrum";
import { generateRows, MAX_GENERATED_ROWS } from "../generate-data.mjs";

// Prepare editable sample feeds and submit them only after an explicit import action.
export default function ImportStudio({
  products,
  busy,
  importCatalog,
  batchUpdateProduct,
}) {
  const [count, setCount] = useState(MAX_GENERATED_ROWS);
  const [initialRows, setInitialRows] = useState("");
  const [feedRows, setFeedRows] = useState("");
  const [error, setError] = useState("");

  // Generate new SKUs or a sync feed that also references a currently visible product.
  function generate(sync) {
    try {
      const generated = generateRows(count, sync ? products : null);
      (sync ? setFeedRows : setInitialRows)(JSON.stringify(generated, null, 2));
      setError("");
    } catch (failure) {
      setError(failure.message);
    }
  }
  // Parse the edited feed before submitting it for authoritative server-side validation.
  function ingest(submit, text) {
    try {
      const rows = JSON.parse(text);
      setError("");
      submit(rows);
    } catch {
      setError("Generate data first, or enter a valid JSON array.");
    }
  }
  return (
    <Flex direction="column" gap="size-250">
      <Heading level={2}>Import studio</Heading>
      <Text>
        Generate up to {MAX_GENERATED_ROWS} records for one bulk write. New
        product SKUs are unique; nothing is written until you submit. Writes are
        not transactional; after an error, inspect the catalog before retrying
        because some records may already be saved.
      </Text>
      <NumberField
        label="Records to generate"
        value={count}
        onChange={setCount}
        minValue={1}
        maxValue={MAX_GENERATED_ROWS}
        step={1}
        isDisabled={busy}
      />
      {error && (
        <InlineAlert variant="negative">
          <Heading>Check your feed</Heading>
          <Content>{error}</Content>
        </InlineAlert>
      )}
      <View
        borderWidth="thin"
        borderColor="gray-300"
        borderRadius="medium"
        padding="size-250"
      >
        <Heading level={3}>New catalog products</Heading>
        <Text>
          One insertMany call inserts the submitted records. Existing SKUs fail
          rather than overwrite.
        </Text>
        <Flex gap="size-100" marginY="size-200" wrap>
          <Button
            variant="secondary"
            isDisabled={busy}
            onPress={() => generate(false)}
          >
            Generate initial catalog
          </Button>
          <Button
            variant="accent"
            isDisabled={busy}
            onPress={() => ingest(importCatalog, initialRows)}
          >
            Import initial catalog
          </Button>
        </Flex>
        <TextArea
          label="Initial catalog JSON"
          value={initialRows}
          onChange={setInitialRows}
          width="100%"
          height="size-2400"
          isDisabled={busy}
        />
      </View>
      <View
        borderWidth="thin"
        borderColor="gray-300"
        borderRadius="medium"
        padding="size-250"
      >
        <Heading level={3}>Batch product updates</Heading>
        <Text>
          One bulkWrite call updates existing products or inserts missing ones.
          Each row uses the same sku, name and price fields as the initial
          catalog.
        </Text>
        <Flex gap="size-100" marginY="size-200" wrap>
          <Button
            variant="secondary"
            isDisabled={busy}
            onPress={() => generate(true)}
          >
            Generate batch updates
          </Button>
          <Button
            variant="accent"
            isDisabled={busy}
            onPress={() => ingest(batchUpdateProduct, feedRows)}
          >
            Batch update products
          </Button>
        </Flex>
        <TextArea
          label="Batch update JSON"
          value={feedRows}
          onChange={setFeedRows}
          width="100%"
          height="size-2400"
          isDisabled={busy}
        />
      </View>
    </Flex>
  );
}
