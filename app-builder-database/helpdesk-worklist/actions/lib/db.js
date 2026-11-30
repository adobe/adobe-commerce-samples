/**
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */

const TICKETS_COLLECTION = 'helpdesk_tickets'

// The deploy hook applies this schema; ABDB enforces it on inserts and updates.
const TICKET_COLLECTION_OPTIONS = {
  validator: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['title', 'status', 'priority', 'createdAt'],
      properties: {
        _id: { bsonType: 'string', minLength: 1 },
        title: { bsonType: 'string', pattern: '\\S' },
        status: { enum: ['open', 'claimed', 'closed'] },
        priority: { enum: [1, 2, 3] },
        createdAt: { bsonType: 'date' },
        assigneeId: { bsonType: ['string', 'null'] },
        claimedAt: { bsonType: ['date', 'null'] },
        description: { bsonType: 'string' }
      }
    }
  }
}

// Partial index: only open tickets are indexed by priority and creation time.
const TICKETS_INDEXES = [{
  key: { priority: 1, createdAt: 1 },
  options: {
    name: 'open_priority_createdAt',
    partialFilterExpression: { status: 'open' }
  }
}]

module.exports = {
  TICKETS_COLLECTION,
  TICKET_COLLECTION_OPTIONS,
  TICKETS_INDEXES,
}
