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
import { Divider, Flex, Heading, Text, View } from "@adobe/react-spectrum";
import InitializationGuide from "./InitializationGuide";
import OperationDetails from "./OperationDetails";
import { describeActivity } from "./lessons";

// Keep all teaching UI separate from the catalog views and service request lifecycle.
export default function ActivityPanel({ history }) {
  return (
    <View
      backgroundColor="gray-100"
      padding="size-250"
      borderRadius="medium"
      minWidth={0}
    >
      <Heading level={2}>Learn by doing</Heading>
      <Text>
        1. Choose a supplier. 2. Make a change. 3. Inspect the SDK call.
      </Text>
      <Divider marginY="size-250" />
      <InitializationGuide />
      <Divider marginY="size-250" />
      <Heading level={3}>Recent activity</Heading>
      {history.length === 0 && (
        <Text>
          Your actions appear here. Select What happened? to explore how each
          one works.
        </Text>
      )}
      {history.map((entry) => {
        const activity = describeActivity(entry);
        return (
          <Flex
            key={entry.id}
            marginBottom="size-250"
            gap="size-100"
            alignItems="start"
            wrap
          >
            <Text flex>{activity}</Text>
            <OperationDetails entry={{ ...entry, activity }} />
          </Flex>
        );
      })}
    </View>
  );
}
