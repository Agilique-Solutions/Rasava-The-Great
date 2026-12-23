import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, StackItem, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Plus, SlidersHorizontal, Star, X } from 'lucide-react';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { formatMinor } from '@/lib/permissions';
import type { MenuItemDto, OutletSettingsDto } from '@/lib/types';

export interface ItemDetailsDialogProps {
  item: MenuItemDto | null;
  resolvedPriceMinor: number;
  isOpen: boolean;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (itemId: string) => void;
  onAddToOrder?: (item: MenuItemDto) => void;
  outlet?: OutletSettingsDto;
}

export function ItemDetailsDialog({
  item,
  resolvedPriceMinor,
  isOpen,
  onClose,
  isFavorite,
  onToggleFavorite,
  onAddToOrder,
  outlet,
}: ItemDetailsDialogProps) {
  if (!item) return null;

  const hasCustomizations = Boolean(item.modifiers && item.modifiers.length > 0);
  const taxPct = ((item.tax_rate_bps || 0) / 100).toFixed(item.tax_rate_bps % 100 === 0 ? 0 : 2);

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      purpose="info"
      width={460}
      padding={0}
      aria-label={item.name}
    >
      <Layout
        header={
          <HStack justify="between" vAlign="center" paddingInline={4} paddingBlockStart={4} paddingBlockEnd={1}>
            <HStack gap={1.5} vAlign="center">
              <DietaryIcon type={item.dietary_type} size={16} />
              {item.short_code && (
                <Badge label={item.short_code.toUpperCase()} variant="neutral" />
              )}
            </HStack>
            <HStack gap={1} vAlign="center">
              <IconButton
                icon={
                  <Icon
                    icon={Star}
                    size="sm"
                    color={isFavorite ? 'accent' : 'secondary'}
                  />
                }
                label={isFavorite ? 'Remove from Favourites' : 'Mark as Favourite'}
                variant="ghost"
                size="sm"
                onClick={() => onToggleFavorite(item.id)}
              />
              <IconButton
                icon={<Icon icon={X} size="sm" />}
                label="Close item details"
                variant="ghost"
                size="sm"
                onClick={onClose}
              />
            </HStack>
          </HStack>
        }
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={3} width="100%">
              <HStack justify="between" vAlign="start" width="100%" gap={3}>
                <StackItem size="fill">
                  <VStack gap={0.5} width="100%">
                    <Heading level={4} weight="bold">
                      {item.name}
                    </Heading>
                    <Text type="body" weight="semibold" hasTabularNumbers>
                      {formatMinor(
                        resolvedPriceMinor,
                        outlet?.currency_symbol,
                        outlet?.minor_unit_decimals
                      )}
                    </Text>
                  </VStack>
                </StackItem>

                {!item.is_available ? (
                  <Badge label="Out of Stock" variant="error" />
                ) : (
                  onAddToOrder && (
                    <Button
                      label={hasCustomizations ? 'Customise' : 'ADD'}
                      variant="primary"
                      size="sm"
                      icon={
                        <Icon icon={hasCustomizations ? SlidersHorizontal : Plus} size="xsm" />
                      }
                      onClick={() => {
                        onAddToOrder(item);
                        onClose();
                      }}
                    />
                  )
                )}
              </HStack>

              {item.description?.trim() && (
                <Text type="body" size="sm" color="secondary">
                  {item.description.trim()}
                </Text>
              )}

              <Divider />

              <VStack gap={2} width="100%">
                <Text type="label" size="xsm" color="secondary" weight="semibold">
                  ITEM PROPERTIES
                </Text>
                <Grid columns={2} gap={3} width="100%">
                  <VStack gap={0}>
                    <Text type="supporting" size="xsm" color="secondary">
                      Category
                    </Text>
                    <Text type="body" size="sm" weight="medium">
                      {item.category_name}
                    </Text>
                  </VStack>
                  <VStack gap={0}>
                    <Text type="supporting" size="xsm" color="secondary">
                      Kitchen Station
                    </Text>
                    <Text type="body" size="sm" weight="medium">
                      {item.kitchen_station || 'MAIN'}
                    </Text>
                  </VStack>
                  <VStack gap={0}>
                    <Text type="supporting" size="xsm" color="secondary">
                      Tax Rule
                    </Text>
                    <Text type="body" size="sm" weight="medium" hasTabularNumbers>
                      {item.tax_regime} · {taxPct}% ({item.tax_code})
                    </Text>
                  </VStack>
                  <VStack gap={0}>
                    <Text type="supporting" size="xsm" color="secondary">
                      Modifiers
                    </Text>
                    <Text type="body" size="sm" weight="medium">
                      {hasCustomizations
                        ? `${item.modifiers!.length} customization group(s)`
                        : 'None'}
                    </Text>
                  </VStack>
                </Grid>
              </VStack>
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
