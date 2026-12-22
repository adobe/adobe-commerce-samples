import { useIms } from '@adobe/aio-commerce-lib-admin-ui/web'
import { useMemo, useRef } from 'react'
import config from '../.generated/connection.json'
import { hostConnectionSettings } from '../host-connection'
import { Promotions } from './Promotions'

export function HostPromotions() {
  const { data: ims, error } = useIms()
  const currentIms = useRef(ims)
  currentIms.current = ims
  const organization = useRef(ims?.imsOrgId)
  if (ims?.imsOrgId) organization.current = ims.imsOrgId
  const embedded = window.self !== window.top
  const host = useMemo(() => {
    if (!embedded) return { settings: undefined, error: undefined }
    if (!ims) return { settings: undefined, error: error?.message ?? 'Commerce Admin did not provide an IMS session.' }
    try {
      return {
        settings: hostConnectionSettings(config, () => {
          const current = currentIms.current
          if (!current) throw new Error('Adobe session is unavailable. Reload the app in Commerce Admin.')
          return { token: current.imsToken, orgId: current.imsOrgId }
        }),
        error: undefined
      }
    } catch (failure) {
      return { settings: undefined, error: failure instanceof Error ? failure.message : 'Automatic connection could not be configured.' }
    }
  }, [embedded, ims?.imsOrgId, !!ims, error?.message])
  return <Promotions key={embedded ? organization.current ?? 'no-session' : 'standalone'}
    embedded={embedded} hostSettings={host.settings} hostError={host.error} />
}
