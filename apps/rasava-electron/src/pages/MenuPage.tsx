import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, StackItem, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { paginateData, pixel, proportional, Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Edit3, Layers, Plus, Search, Trash2 } from 'lucide-react';
import { useDashboardToolbar } from '@/components/dashboard/DashboardToolbarContext';
import { DietaryIcon } from '@/components/ui/DietaryIcon';
import { FormDialog } from '@/components/ui/FormDialog';
import { TablePagination } from '@/components/ui/TablePagination';
import { rasavaApi } from '@/lib/api';
import { formatMinor, hasPermission } from '@/lib/permissions';
import type { LoginResponse, MenuItemDto, OutletSettingsDto } from '@/lib/types';

type MenuRow = MenuItemDto & Record<string, unknown>;

export function MenuPage({
  serverUrl,
  session,
  outlet,
  menu,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  menu: MenuItemDto[];
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const canManage = hasPermission(session, 'menu.manage');
  const minorScale = 10 ** (outlet?.minor_unit_decimals ?? 2);

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [stockFilter, setStockFilter] = useState<'all' | 'available' | 'unavailable'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Category modal
  const [isCatOpen, setIsCatOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catOrder, setCatOrder] = useState(1);

  // Dish modal
  const [editingItem, setEditingItem] = useState<MenuItemDto | null>(null);
  const [isItemOpen, setIsItemOpen] = useState(false);
  const [itemCategoryId, setItemCategoryId] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemShortCode, setItemShortCode] = useState('');
  const [itemDietary, setItemDietary] = useState('VEG');
  const [itemPriceMajor, setItemPriceMajor] = useState('0');
  const [itemStation, setItemStation] = useState('KITCHEN');
  const [itemTaxGroupId, setItemTaxGroupId] = useState('');
  const [itemAvailable, setItemAvailable] = useState(true);

  const { data: categories = [] } = useQuery({
    queryKey: ['menu', 'categories', serverUrl],
    queryFn: () => rasavaApi.listCategories(serverUrl, session.token),
  });

  const invalidateMenu = () => void queryClient.invalidateQueries({ queryKey: ['menu'] });

  const openNewItem = () => {
    setEditingItem(null);
    setItemCategoryId(selectedCategory !== 'all' ? selectedCategory : categories[0]?.id ?? '');
    setItemName('');
    setItemShortCode('');
    setItemDietary('VEG');
    setItemPriceMajor('0');
    setItemStation(outlet?.kitchen_stations[0]?.code ?? 'KITCHEN');
    setItemTaxGroupId(
      outlet?.tax_groups.find((t) => t.is_default)?.id ?? outlet?.tax_groups[0]?.id ?? ''
    );
    setItemAvailable(true);
    setIsItemOpen(true);
  };

  const openEditItem = (m: MenuItemDto) => {
    setEditingItem(m);
    setItemCategoryId(m.category_id);
    setItemName(m.name);
    setItemShortCode(m.short_code ?? '');
    setItemDietary(m.dietary_type);
    setItemPriceMajor((m.base_price_minor / minorScale).toFixed(outlet?.minor_unit_decimals ?? 2));
    setItemStation(m.kitchen_station);
    setItemTaxGroupId(m.tax_group_id ?? outlet?.tax_groups[0]?.id ?? '');
    setItemAvailable(m.is_available);
    setIsItemOpen(true);
  };

  useDashboardToolbar({
    label: 'Menu Catalogue',
    title: 'Menu Catalogue',
    endContent: (
      <HStack gap={2} vAlign="center">
        <TextInput
          label="Search dishes"
          isLabelHidden
          placeholder="Search dish, code, category..."
          value={searchQuery}
          onChange={(v) => {
            setSearchQuery(v);
            setPage(1);
          }}
          startIcon={Search}
          hasClear
          size="sm"
          width={220}
          autoComplete="off"
        />
        {canManage && (
          <>
            <Button
              label="Categories"
              variant="secondary"
              size="sm"
              icon={<Icon icon={Layers} size="sm" />}
              onClick={() => setIsCatOpen(true)}
            />
            <Button
              label="Add Dish"
              variant="primary"
              size="sm"
              icon={<Icon icon={Plus} size="sm" />}
              isDisabled={categories.length === 0}
              onClick={openNewItem}
            />
          </>
        )}
      </HStack>
    ),
  });

  const toggleAvailMutation = useMutation({
    mutationFn: ({ id, avail }: { id: string; avail: boolean }) =>
      rasavaApi.toggleMenuAvailability(serverUrl, session.token, id, avail),
    onSuccess: invalidateMenu,
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Toggle failed' }),
  });

  const createCatMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createCategory(serverUrl, session.token, {
        name: catName.trim(),
        display_order: catOrder,
        is_active: true,
      }),
    onSuccess: () => {
      invalidateMenu();
      setIsCatOpen(false);
      setCatName('');
      toast({ body: 'Category added' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Create category failed' }),
  });

  const deleteCatMutation = useMutation({
    mutationFn: (id: string) => rasavaApi.deleteCategory(serverUrl, session.token, id),
    onSuccess: () => {
      invalidateMenu();
      setSelectedCategory('all');
      toast({ body: 'Category deleted' });
    },
  });

  const saveItemMutation = useMutation({
    mutationFn: async () => {
      const taxGroup =
        outlet?.tax_groups.find((tg) => tg.id === itemTaxGroupId) ?? outlet?.tax_groups[0];
      const totalBps = taxGroup ? taxGroup.components.reduce((acc, c) => acc + c.rate_bps, 0) : 500;
      const body = {
        category_id: itemCategoryId || categories[0]?.id || '',
        name: itemName.trim(),
        short_code: itemShortCode.trim() || null,
        dietary_type: itemDietary,
        description: null,
        tax_code: taxGroup?.name ?? 'STD',
        tax_group_id: taxGroup?.id ?? null,
        tax_regime: taxGroup?.tax_regime ?? 'GST',
        tax_rate_bps: totalBps,
        base_price_minor: Math.round((Number(itemPriceMajor) || 0) * minorScale),
        kitchen_station: itemStation,
        is_available: itemAvailable,
        is_active: true,
        modifiers: editingItem?.modifiers ?? [],
        channel_prices: editingItem?.channel_prices ?? [],
      };
      if (editingItem) {
        return rasavaApi.updateMenuItem(serverUrl, session.token, editingItem.id, body);
      }
      return rasavaApi.createMenuItem(serverUrl, session.token, body);
    },
    onSuccess: () => {
      invalidateMenu();
      setIsItemOpen(false);
      toast({ body: editingItem ? 'Dish updated' : 'Dish created' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Save dish failed' }),
  });

  const deleteItemMutation = useMutation({
    mutationFn: (id: string) => rasavaApi.deleteMenuItem(serverUrl, session.token, id),
    onSuccess: () => {
      invalidateMenu();
      toast({ body: 'Dish deleted' });
    },
  });

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menu.filter((item) => {
      if (selectedCategory !== 'all' && item.category_id !== selectedCategory) return false;
      if (stockFilter === 'available' && !item.is_available) return false;
      if (stockFilter === 'unavailable' && item.is_available) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.short_code?.toLowerCase().includes(q) ?? false) ||
        item.category_name.toLowerCase().includes(q)
      );
    });
  }, [menu, searchQuery, selectedCategory, stockFilter]);

  const safePage = Math.min(page, Math.max(1, Math.ceil(filteredItems.length / pageSize)));
  const paginatedRows = useMemo(
    () => paginateData(filteredItems as MenuRow[], safePage, pageSize),
    [filteredItems, pageSize, safePage]
  );

  const columns = useMemo(
    () => [
      {
        key: 'name',
        header: 'Dish',
        width: proportional(1, { minWidth: 240 }),
        renderCell: (row: MenuRow) => (
          <HStack gap={2} vAlign="start">
            <DietaryIcon type={row.dietary_type} size={14} />
            <StackItem size="fill">
              <VStack gap={0.5} width="100%">
                <HStack gap={1.5} vAlign="center" wrap="wrap">
                  <Text type="body" weight="medium" size="sm">
                    {row.name}
                  </Text>
                  {row.short_code && (
                    <Text type="supporting" color="secondary" size="xsm">
                      #{row.short_code}
                    </Text>
                  )}
                </HStack>
                <Text type="supporting" color="secondary" size="xsm">
                  {row.kitchen_station} · Tax {row.tax_code} ({(row.tax_rate_bps / 100).toFixed(1)}%)
                </Text>
              </VStack>
            </StackItem>
          </HStack>
        ),
      },
      {
        key: 'category_name',
        header: 'Category',
        width: pixel(160),
        renderCell: (row: MenuRow) => (
          <Text type="body" color="secondary" size="sm" maxLines={1}>
            {row.category_name}
          </Text>
        ),
      },
      {
        key: 'base_price_minor',
        header: 'Price',
        width: pixel(110),
        align: 'end' as const,
        renderCell: (row: MenuRow) => (
          <Text type="body" weight="semibold" size="sm" hasTabularNumbers>
            {formatMinor(
              row.base_price_minor,
              outlet?.currency_symbol,
              outlet?.minor_unit_decimals
            )}
          </Text>
        ),
      },
      {
        key: 'is_available',
        header: 'In Stock',
        width: pixel(100),
        align: 'center' as const,
        renderCell: (row: MenuRow) => (
          <Switch
            label={`Toggle availability for ${row.name}`}
            isLabelHidden
            value={row.is_available}
            isDisabled={!canManage}
            onChange={(avail) => toggleAvailMutation.mutate({ id: row.id, avail })}
          />
        ),
      },
      ...(canManage
        ? [
            {
              key: 'actions',
              header: '',
              width: pixel(60),
              align: 'end' as const,
              renderCell: (row: MenuRow) => {
                const items: DropdownMenuOption[] = [
                  {
                    id: 'edit',
                    label: 'Edit Dish',
                    icon: <Icon icon={Edit3} size="sm" />,
                    onClick: () => openEditItem(row),
                  },
                  { type: 'divider' },
                  {
                    id: 'delete',
                    label: 'Delete Dish',
                    icon: <Icon icon={Trash2} size="sm" />,
                    variant: 'destructive',
                    onClick: () => deleteItemMutation.mutate(row.id),
                  },
                ];
                return <MoreMenu items={items} label={`Actions for ${row.name}`} size="sm" variant="ghost" />;
              },
            },
          ]
        : []),
    ],
    [canManage, outlet?.currency_symbol, outlet?.minor_unit_decimals]
  );

  return (
    <>
      <Layout
        height="fill"
        content={
          <LayoutContent padding={4} isScrollable>
            <VStack gap={4} width="100%">
              <HStack justify="between" vAlign="center" gap={2} width="100%" wrap="wrap">
                <SegmentedControl
                  label="Stock availability filter"
                  value={stockFilter}
                  onChange={(v) => {
                    setStockFilter(v as 'all' | 'available' | 'unavailable');
                    setPage(1);
                  }}
                  size="sm"
                >
                  <SegmentedControlItem label={`All (${menu.length})`} value="all" />
                  <SegmentedControlItem
                    label={`In Stock (${menu.filter((m) => m.is_available).length})`}
                    value="available"
                  />
                  <SegmentedControlItem
                    label={`Out (${menu.filter((m) => !m.is_available).length})`}
                    value="unavailable"
                  />
                </SegmentedControl>

                <Selector
                  label="Category"
                  isLabelHidden
                  size="sm"
                  width={200}
                  value={selectedCategory}
                  onChange={(v) => {
                    setSelectedCategory(v);
                    setPage(1);
                  }}
                  options={[
                    { value: 'all', label: 'All Categories' },
                    ...categories.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
              </HStack>

              {filteredItems.length === 0 ? (
                <Center axis="both" width="100%" minHeight="320px">
                  <EmptyState
                    title="No menu items"
                    description="Create a category and add dishes to build your catalogue."
                    isCompact
                  />
                </Center>
              ) : (
                <Card padding={0} width="100%">
                  <Table
                    aria-label="Menu Catalogue"
                    columns={columns}
                    data={paginatedRows}
                    idKey="id"
                    density="compact"
                  />
                </Card>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          filteredItems.length > 0 ? (
            <TablePagination
              page={safePage}
              pageSize={pageSize}
              totalItems={filteredItems.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          ) : undefined
        }
      />

      <FormDialog
        isOpen={isCatOpen}
        onClose={() => setIsCatOpen(false)}
        title="Menu Categories"
        submitLabel="Add Category"
        isSubmitDisabled={!catName.trim()}
        isSubmitting={createCatMutation.isPending}
        onSubmit={() => createCatMutation.mutate()}
      >
        <VStack gap={2} width="100%">
          {categories.map((c) => (
            <HStack key={c.id} justify="between" vAlign="center" width="100%">
              <Text type="body" size="sm">
                {c.name} ({menu.filter((m) => m.category_id === c.id).length} items)
              </Text>
              {menu.filter((m) => m.category_id === c.id).length === 0 && (
                <Button
                  label="Delete"
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteCatMutation.mutate(c.id)}
                />
              )}
            </HStack>
          ))}
        </VStack>
        <TextInput label="New Category Name" value={catName} onChange={setCatName} width="100%" />
        <NumberInput label="Display Order" value={catOrder} min={0} onChange={(v) => setCatOrder(v ?? 0)} width="100%" />
      </FormDialog>

      <FormDialog
        isOpen={isItemOpen}
        onClose={() => setIsItemOpen(false)}
        width={500}
        title={editingItem ? `Edit ${editingItem.name}` : 'New Menu Item'}
        submitLabel="Save Dish"
        isSubmitDisabled={!itemName.trim()}
        isSubmitting={saveItemMutation.isPending}
        onSubmit={() => saveItemMutation.mutate()}
      >
        <Selector
          label="Category"
          options={categories.map((c) => ({ value: c.id, label: c.name }))}
          value={itemCategoryId}
          onChange={setItemCategoryId}
          width="100%"
        />
        <Grid columns={{ minWidth: 180, max: 2, repeat: 'fit' }} gap={3} width="100%">
          <TextInput label="Dish Name" value={itemName} onChange={setItemName} width="100%" />
          <TextInput label="Short Code" value={itemShortCode} onChange={setItemShortCode} width="100%" />
        </Grid>
        <Grid columns={{ minWidth: 140, max: 3, repeat: 'fit' }} gap={3} width="100%">
          <TextInput label={`Price (${outlet?.currency_symbol ?? ''})`} value={itemPriceMajor} onChange={setItemPriceMajor} width="100%" />
          <Selector
            label="Dietary Type"
            options={['VEG', 'NON_VEG', 'EGG', 'VEGAN', 'NA'].map((d) => ({ value: d, label: d }))}
            value={itemDietary}
            onChange={setItemDietary}
            width="100%"
          />
          <Selector
            label="Kitchen Station"
            options={(outlet?.kitchen_stations ?? [{ code: 'KITCHEN', name: 'Kitchen' }]).map((s) => ({
              value: s.code,
              label: s.name,
            }))}
            value={itemStation}
            onChange={setItemStation}
            width="100%"
          />
        </Grid>
        <Selector
          label="Tax Group"
          options={(outlet?.tax_groups ?? []).map((tg) => ({
            value: tg.id,
            label: `${tg.name} (${tg.tax_regime})`,
          }))}
          value={itemTaxGroupId}
          onChange={setItemTaxGroupId}
          width="100%"
        />
        <Switch label="Available for ordering" value={itemAvailable} onChange={setItemAvailable} />
      </FormDialog>
    </>
  );
}
