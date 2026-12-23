import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Minus, Plus } from 'lucide-react';
import { FormDialog, ManagerPinInput } from '@/components/ui/FormDialog';

export interface CancelItemTarget {
  orderId: string;
  orderItemId: string;
  itemName: string;
  maxQty: number;
  kotStatus: string;
  expectedVersion?: number;
}

export interface CancelKotItemDialogProps {
  target: CancelItemTarget | null;
  reasons?: string[];
  isLoading?: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onConfirm: (payload: {
    cancelQty: number;
    reason: string;
    managerPin?: string;
  }) => void;
}

const FALLBACK_REASONS = [
  'Guest changed mind',
  'Wrong item punched',
  'Kitchen out of stock',
  'Delay in preparation',
];

export function CancelKotItemDialog({
  target,
  reasons,
  isLoading = false,
  errorMessage,
  onClose,
  onConfirm,
}: CancelKotItemDialogProps) {
  const presetList = useMemo(
    () => (reasons && reasons.length > 0 ? reasons : FALLBACK_REASONS),
    [reasons]
  );

  const [cancelQty, setCancelQty] = useState(1);
  const [selectedReason, setSelectedReason] = useState(presetList[0] ?? 'Guest changed mind');
  const [notes, setNotes] = useState('');
  const [managerPin, setManagerPin] = useState('');

  useEffect(() => {
    if (!target) return;
    setCancelQty(target.maxQty);
    setSelectedReason(presetList[0] ?? 'Guest changed mind');
    setNotes('');
    setManagerPin('');
  }, [presetList, target]);

  if (!target) return null;

  const isPostCook = ['READY', 'SERVED', 'PREPARING'].includes(
    target.kotStatus.toUpperCase()
  );
  const combinedReason = notes.trim()
    ? `${selectedReason} — ${notes.trim()}`
    : selectedReason;

  return (
    <FormDialog
      isOpen={Boolean(target)}
      onClose={onClose}
      title={`Cancel ${target.itemName}`}
      subtitle="Logged to Audit & Cancellation Report"
      width={440}
      errorTitle="Unable to Void Item"
      errorMessage={errorMessage}
      cancelLabel="Keep Active"
      submitLabel={
        cancelQty < target.maxQty
          ? `Void ${cancelQty} of ${target.maxQty}`
          : 'Confirm Void'
      }
      submitVariant="destructive"
      isSubmitting={isLoading}
      isSubmitDisabled={!combinedReason.trim()}
      onSubmit={() =>
        onConfirm({
          cancelQty,
          reason: combinedReason,
          managerPin: managerPin.trim() || undefined,
        })
      }
    >
      {isPostCook && (
        <Banner
          status="warning"
          title="Kitchen preparation already started"
          description="This item is marked ready/served in kitchen and will be recorded as post-prep void."
        />
      )}

      {target.maxQty > 1 && (
        <HStack justify="between" vAlign="center" width="100%">
          <VStack gap={0}>
            <Text type="label" weight="medium">
              Quantity to Cancel
            </Text>
            <Text type="supporting" color="secondary" size="xsm">
              {target.maxQty} active on order
            </Text>
          </VStack>
          <HStack gap={1.5} vAlign="center">
            <IconButton
              icon={<Icon icon={Minus} size="sm" />}
              label="Decrease cancel quantity"
              variant="secondary"
              size="sm"
              isDisabled={cancelQty <= 1}
              onClick={() => setCancelQty((q) => Math.max(1, q - 1))}
            />
            <HStack width={28} justify="center" vAlign="center">
              <Text type="body" weight="semibold" hasTabularNumbers>
                {cancelQty}
              </Text>
            </HStack>
            <IconButton
              icon={<Icon icon={Plus} size="sm" />}
              label="Increase cancel quantity"
              variant="secondary"
              size="sm"
              isDisabled={cancelQty >= target.maxQty}
              onClick={() => setCancelQty((q) => Math.min(target.maxQty, q + 1))}
            />
          </HStack>
        </HStack>
      )}

      <VStack gap={1.5} width="100%">
        <Text type="label" weight="medium">
          Cancellation Reason *
        </Text>
        <HStack gap={1.5} wrap="wrap" width="100%">
          {presetList.map((reason) => (
            <Button
              key={reason}
              label={reason}
              size="sm"
              variant={selectedReason === reason ? 'primary' : 'secondary'}
              onClick={() => setSelectedReason(reason)}
            />
          ))}
        </HStack>
      </VStack>

      <TextInput
        label="Additional Remarks"
        isOptional
        placeholder="Optional note..."
        value={notes}
        onChange={setNotes}
        width="100%"
        autoComplete="off"
      />

      <ManagerPinInput value={managerPin} onChange={setManagerPin} size="md" />
    </FormDialog>
  );
}
