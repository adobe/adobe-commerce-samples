import { createExtensionApp } from '@adobe/aio-commerce-lib-admin-ui/web'
import '@react-spectrum/s2/page.css'
import config from '../../src/commerce-extensibility-1/.generated/app.commerce.manifest.json'
import { HostPromotions } from './components/HostPromotions'
import './studio.css'

createExtensionApp({
  menu: <HostPromotions />,
  metadata: { extensionId: config.metadata.id }
})
