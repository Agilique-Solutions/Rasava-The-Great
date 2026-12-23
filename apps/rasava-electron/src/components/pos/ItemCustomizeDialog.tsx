import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, LayoutFooter, StackItem, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckSquare, Circle, CircleDot, Minus, Plus, Square } from 'lucide-react';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { formatMinor } from '@/lib/permissions';
import type { MenuItemDto, OutletSettingsDto } from '@/lib/types';

export interface ItemCustomizeDialogProps {
  item: MenuItemDto | null;
  resolvedBasePriceMinor: number;
  isEditing: boolean;
  qty: number;
  onChangeQty: (next: number) => void;
  selectedByGroup: Record<string, string[]>;
  onChangeSelection: (next: Record<string, string[]>) => void;
  note: string;
  onChangeNote: (next: string) => void;
  outlet?: OutletSettingsDto;
  onClose: () => void;
  onConfirm: () => void;
}

export function ItemCustomizeDialog({
  item,
  resolvedBasePriceMinor,
  isEditing,
  qty,
  onChangeQty,
  selectedByGroup,
  onChangeSelection,
  note,
  onChangeNote,
  outlet,
  onClose,
  onConfirm,
}: ItemCustomizeDialogProps) {
  const groups = item?.modifiers ?? [];

  const isValid = groups.every((grp) => {
    const count = (selectedByGroup[grp.id] ?? []).length;
    const minReq = grp.min_select > 0 ? grp.min_select : grp.is_required ? 1 : 0;
    if (minReq > 0 && count < minReq) return false;
    if (grp.max_select > 0 && count > grp.max_select) return false;
    return true;
  });

  const deltaMinor = groups.reduce((sum, grp) => {
    const chosenIds = new Set(selectedByGroup[grp.id] ?? []);
    return (
      sum +
      grp.options
        .filter((o) => chosenIds.has(o.id))
        .reduce((optSum, o) => optSum + o.price_delta_minor, 0)
    );
  }, 0);

  const unitTotalMinor = resolvedBasePriceMinor + deltaMinor;

  return (
    <Dialog
      isOpen={Boolean(item)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={440}
    >
      <Layout
        header={
          <DialogHeader
            title={item?.name ?? 'Customise Dish'}
            subtitle={
              item
                ? formatMinor(
                    resolvedBasePriceMinor,
                    outlet?.currency_symbol,
                    outlet?.minor_unit_decimals
                  )
                : undefined
            }
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
            hasDivider
          />
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={4} width="100%">
              {groups.map((grp) => {
                const isVariant = grp.selection_type === 'SINGLE';
                const currentIds = selectedByGroup[grp.id] ?? [];
                const minReq = grp.min_select > 0 ? grp.min_select : grp.is_required ? 1 : 0;
                const constraintLabel =
                  minReq > 0 && grp.max_select > 0
                    ? isVariant
                      ? 'Required'
                      : `Choose ${minReq}–${grp.max_select}`
                    : minReq > 0
                      ? `Min ${minReq}`
                      : grp.max_select > 0 && !isVariant
                        ? `Up to ${grp.max_select}`
                        : 'Optional';

                return (
                  <VStack key={grp.id} gap={1.5} width="100%">
                    <HStack justify="between" vAlign="center" width="100%">
                      <Text type="label" weight="semibold">
                        {grp.name}
                      </Text>
                      <Text type="supporting" size="xsm" color="secondary">
                        {constraintLabel}
                      </Text>
                    </HStack>

                    <List density="compact" hasDividers>
                      {grp.options.map((opt) => {
                        const checked = currentIds.includes(opt.id);
                        const reachedMax =
                          !isVariant &&
                          !checked &&
                          grp.max_select > 0 &&
                          currentIds.length >= grp.max_select;

                        const handleSelect = () => {
                          if (reachedMax) return;
                          if (isVariant) {
                            onChangeSelection({
                              ...selectedByGroup,
                              [grp.id]: [opt.id],
                            });
                            return;
                          }
                          const existing = selectedByGroup[grp.id] ?? [];
                          if (!checked && grp.max_select > 0 && existing.length >= grp.max_select) {
                            return;
                          }
                          onChangeSelection({
                            ...selectedByGroup,
                            [grp.id]: checked
                              ? existing.filter((id) => id !== opt.id)
                              : [...existing, opt.id],
                          });
                        };

                        return (
                          <ListItem
                            key={opt.id}
                            itemKey={opt.id}
                            startContent={<DietaryIcon type={item?.dietary_type} size={14} />}
                            label={opt.name}
                            isDisabled={reachedMax}
                            onClick={handleSelect}
                            endContent={
                              <HStack gap={2} vAlign="center">
                                {opt.price_delta_minor !== 0 && (
                                  <Text type="supporting" color="secondary" size="sm" hasTabularNumbers>
                                    {opt.price_delta_minor > 0 ? '+' : ''}
                                    {formatMinor(
                                      opt.price_delta_minor,
                                      outlet?.currency_symbol,
                                      outlet?.minor_unit_decimals
                                    )}
                                  </Text>
                                )}
                                {isVariant ? (
                                  <Icon
                                    icon={checked ? CircleDot : Circle}
                                    size="sm"
                                    color={checked ? 'accent' : 'secondary'}
                                  />
                                ) : (
                                  <Icon
                                    icon={checked ? CheckSquare : Square}
                                    size="sm"
                                    color={checked ? 'accent' : 'secondary'}
                                  />
                                )}
                              </HStack>
                            }
                          />
                        );
                      })}
                    </List>
                  </VStack>
                );
              })}

              <TextInput
                label="Item Preparation Note"
                isOptional
                placeholder="e.g. Less spicy, extra sauce..."
                value={note}
                onChange={onChangeNote}
                width="100%"
                autoComplete="off"
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter padding={4} hasDivider>
            <HStack gap={3} vAlign="center" width="100%">
              <HStack gap={1} vAlign="center">
                <IconButton
                  icon={<Icon icon={Minus} size="sm" />}
                  label="Decrease quantity"
                  variant="secondary"
                  size="md"
                  isDisabled={qty <= 1}
                  onClick={() => onChangeQty(Math.max(1, qty - 1))}
                />
                <HStack width={24} justify="center" vAlign="center">
                  <Text type="body" size="sm" weight="semibold" hasTabularNumbers>
                    {qty}
                  </Text>
                </HStack>
                <IconButton
                  icon={<Icon icon={Plus} size="sm" />}
                  label="Increase quantity"
                  variant="secondary"
                  size="md"
                  onClick={() => onChangeQty(qty + 1)}
                />
              </HStack>
              <StackItem size="fill">
                <Button
                  label={`${isEditing ? 'Update Item' : 'Add Item'} | ${formatMinor(
                    unitTotalMinor * qty,
                    outlet?.currency_symbol,
                    outlet?.minor_unit_decimals
                  )}`}
                  variant="primary"
                  size="md"
                  width="100%"
                  isDisabled={!isValid}
                  onClick={onConfirm}
                />
              </StackItem>
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
