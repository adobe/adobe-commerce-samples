import { useEffect, useState, type ReactNode } from 'react'
import { AlertDialog, Content, Dialog, DialogContainer, Heading } from '@react-spectrum/s2'

export function Modal({ title, children, onClose, wide = false, extraWide = false, hasChanges = false, busy = false }: {
  title: string; children: ReactNode | ((close: () => void) => ReactNode)
  onClose: () => void; wide?: boolean; extraWide?: boolean; hasChanges?: boolean; busy?: boolean
}) {
  const [discard, setDiscard] = useState(false)
  useEffect(() => {
    if (!hasChanges) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasChanges])
  const close = () => {
    if (busy) return
    if (hasChanges) setDiscard(true)
    else onClose()
  }
  return <><DialogContainer onDismiss={close}>
    <Dialog size={extraWide ? 'XL' : wide ? 'L' : 'M'} isDismissible={!busy} isKeyboardDismissDisabled={busy} UNSAFE_className="pm-dialog">
      <Heading slot="title">{title}</Heading>
      <Content UNSAFE_style={{ padding: 0 }}>{typeof children === 'function' ? children(close) : children}</Content>
    </Dialog>
  </DialogContainer>
    <DialogContainer onDismiss={() => setDiscard(false)}>
      {discard && <AlertDialog title="Discard unsaved changes?" variant="destructive"
        cancelLabel="Keep editing" primaryActionLabel="Discard changes" autoFocusButton="cancel"
        onCancel={() => setDiscard(false)} onPrimaryAction={() => { setDiscard(false); onClose() }}>
        Your saved data will not change. Only the edits in this form will be discarded.
      </AlertDialog>}
    </DialogContainer>
  </>
}
