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

export class ActionError extends Error {
  constructor (status, message, body) {
    super(message)
    this.name = 'ActionError'
    this.status = status
    this.body = body
  }
}

export default async function actionWebInvoke (actionUrl, headers, params, { method = 'POST', signal } = {}) {
  const url = new URL(actionUrl)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('Action URLs must use HTTPS, or HTTP on localhost.')
  }

  const options = {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    credentials: 'omit',
    redirect: 'error',
    signal
  }
  if (method === 'GET') {
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)))
  } else {
    options.body = JSON.stringify(params)
  }

  const response = await fetch(url.toString(), options)
  let body
  try {
    body = await response.json()
  } catch (error) {
    if (signal && signal.aborted) throw error
    throw new Error(`The action returned an unreadable response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    const message = typeof body?.error === 'string'
      ? body.error
      : 'The action could not complete the request.'
    throw new ActionError(response.status, message, body)
  }
  return body
}
