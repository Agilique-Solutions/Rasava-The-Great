import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Database, Plus, Printer, Search, Shield, Trash2 } from 'lucide-react';
import { FormDialog } from '@/components/ui/FormDialog';
import { rasavaApi } from '@/lib/api';
import { formatMinor, hasPermission } from '@/lib/permissions';
import type {
  LoginResponse,
  OutletSettingsDto,
  RoleDto,
  RoundOffMode,
  StaffDto,
  TaxPricingMode,
} from '@/lib/types';

type SettingsSectionId = 'OUTLET' | 'TAX' | 'FLOOR' | 'PRINTERS' | 'RBAC';

export function SettingsPage({
  serverUrl,
  session,
  outlet,
}: {
  serverUrl: string;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const canSettings = hasPermission(session, 'settings.manage');
  const canStaff = hasPermission(session, 'staff.manage');
  const minorScale = 10 ** (outlet?.minor_unit_decimals ?? 2);

  const [activePanel, setActivePanel] = useState<SettingsSectionId>(
    canSettings ? 'OUTLET' : 'RBAC'
  );
  const [navQuery, setNavQuery] = useState('');

  // Outlet form state
  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState('IN');
  const [regionCode, setRegionCode] = useState('MH');
  const [currencyCode, setCurrencyCode] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [minorDecimals, setMinorDecimals] = useState(2);
  const [locale, setLocale] = useState('en-IN');
  const [licenseLabel, setLicenseLabel] = useState('FSSAI');
  const [licenseNo, setLicenseNo] = useState('');
  const [taxId, setTaxId] = useState('');
  const [grievanceEmail, setGrievanceEmail] = useState('');
  const [dayCutoff, setDayCutoff] = useState('04:00');
  const [fyStartMonth, setFyStartMonth] = useState(4);
  const [taxEnabled, setTaxEnabled] = useState(true);
  const [taxPricingMode, setTaxPricingMode] = useState<TaxPricingMode>('EXCLUSIVE');
  const [roundOffMode, setRoundOffMode] = useState<RoundOffMode>('NEAREST_WHOLE');
  const [invoiceTemplate, setInvoiceTemplate] = useState('');

  const resetOutletDraft = () => {
    if (!outlet) return;
    setName(outlet.name);
    setCountryCode(outlet.country_code);
    setRegionCode(outlet.region_code);
    setCurrencyCode(outlet.currency_code);
    setCurrencySymbol(outlet.currency_symbol);
    setMinorDecimals(outlet.minor_unit_decimals);
    setLocale(outlet.locale);
    setLicenseLabel(outlet.license_label);
    setLicenseNo(outlet.license_no);
    setTaxId(outlet.tax_id);
    setGrievanceEmail(outlet.grievance_email);
    setDayCutoff(outlet.day_cutoff_hhmm);
    setFyStartMonth(outlet.fy_start_month);
    setTaxEnabled(outlet.tax_enabled);
    setTaxPricingMode(outlet.tax_pricing_mode);
    setRoundOffMode(outlet.round_off_mode);
    setInvoiceTemplate(outlet.invoice_number_template);
  };

  useEffect(() => {
    resetOutletDraft();
  }, [outlet]);

  const isOutletDirty = useMemo(() => {
    if (!outlet) return false;
    return (
      name !== outlet.name ||
      countryCode !== outlet.country_code ||
      regionCode !== outlet.region_code ||
      currencyCode !== outlet.currency_code ||
      currencySymbol !== outlet.currency_symbol ||
      minorDecimals !== outlet.minor_unit_decimals ||
      locale !== outlet.locale ||
      licenseLabel !== outlet.license_label ||
      licenseNo !== outlet.license_no ||
      taxId !== outlet.tax_id ||
      grievanceEmail !== outlet.grievance_email ||
      dayCutoff !== outlet.day_cutoff_hhmm ||
      fyStartMonth !== outlet.fy_start_month ||
      taxEnabled !== outlet.tax_enabled ||
      taxPricingMode !== outlet.tax_pricing_mode ||
      roundOffMode !== outlet.round_off_mode ||
      invoiceTemplate !== outlet.invoice_number_template
    );
  }, [
    countryCode,
    currencyCode,
    currencySymbol,
    dayCutoff,
    fyStartMonth,
    grievanceEmail,
    invoiceTemplate,
    licenseLabel,
    licenseNo,
    locale,
    minorDecimals,
    name,
    outlet,
    regionCode,
    roundOffMode,
    taxEnabled,
    taxId,
    taxPricingMode,
  ]);

  // Tax group & charge quick-add
  const [tgName, setTgName] = useState('');
  const [tgRegime, setTgRegime] = useState('GST');
  const [tgRatePct, setTgRatePct] = useState('5');
  const [chargeCode, setChargeCode] = useState('');
  const [chargeName, setChargeName] = useState('');
  const [chargeValue, setChargeValue] = useState('0');

  // Floor & Tables
  const { data: sections = [] } = useQuery({
    queryKey: ['tables', 'sections', serverUrl],
    queryFn: () => rasavaApi.listFloorSections(serverUrl, session.token),
  });
  const { data: tables = [] } = useQuery({
    queryKey: ['tables', serverUrl],
    queryFn: () => rasavaApi.listTables(serverUrl, session.token),
  });
  const [secName, setSecName] = useState('');
  const [tblSectionId, setTblSectionId] = useState('');
  const [tblCode, setTblCode] = useState('');
  const [tblCap, setTblCap] = useState(4);

  // Printers & Jobs
  const [osPrinters, setOsPrinters] = useState<Array<{ name: string; displayName: string }>>([]);
  const [prName, setPrName] = useState('');
  const [prTransport, setPrTransport] = useState<'OS_SYSTEM' | 'TCP_9100'>('OS_SYSTEM');
  const [prOsName, setPrOsName] = useState('');
  const [prIp, setPrIp] = useState('');
  const { data: printJobs = [] } = useQuery({
    queryKey: ['print-jobs', serverUrl],
    queryFn: () => rasavaApi.listPrintJobs(serverUrl, session.token),
    enabled: activePanel === 'PRINTERS',
  });

  // RBAC: Permissions, Custom Roles & Staff
  const { data: permissions = [] } = useQuery({
    queryKey: ['staff', 'permissions', serverUrl],
    queryFn: () => rasavaApi.listPermissions(serverUrl, session.token),
    enabled: canStaff && activePanel === 'RBAC',
  });
  const { data: roles = [] } = useQuery({
    queryKey: ['staff', 'roles', serverUrl],
    queryFn: () => rasavaApi.listRoles(serverUrl, session.token),
    enabled: canStaff && activePanel === 'RBAC',
  });
  const { data: staffList = [] } = useQuery({
    queryKey: ['staff', 'list', serverUrl],
    queryFn: () => rasavaApi.listStaff(serverUrl, session.token),
    enabled: canStaff && activePanel === 'RBAC',
  });

  const [isRoleOpen, setIsRoleOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleDto | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleDesc, setRoleDesc] = useState('');
  const [rolePerms, setRolePerms] = useState<string[]>([]);
  const [roleMaxDisc, setRoleMaxDisc] = useState(15);
  const [roleMaxVoid, setRoleMaxVoid] = useState(1000);

  const [isStaffOpen, setIsStaffOpen] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffDto | null>(null);
  const [stUsername, setStUsername] = useState('');
  const [stName, setStName] = useState('');
  const [stRoleId, setStRoleId] = useState('');
  const [stPassword, setStPassword] = useState('');
  const [stPin, setStPin] = useState('');
  const [stActive, setStActive] = useState(true);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['settings'] });
    void queryClient.invalidateQueries({ queryKey: ['tables'] });
    void queryClient.invalidateQueries({ queryKey: ['staff'] });
    void queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
  };

  const saveOutletMutation = useMutation({
    mutationFn: () =>
      rasavaApi.updateSettings(serverUrl, session.token, {
        name: name.trim(),
        region_code: regionCode.trim(),
        country_code: countryCode.trim(),
        currency_code: currencyCode.trim(),
        currency_symbol: currencySymbol.trim(),
        minor_unit_decimals: minorDecimals,
        locale: locale.trim(),
        license_label: licenseLabel.trim(),
        license_no: licenseNo.trim(),
        tax_id: taxId.trim(),
        grievance_email: grievanceEmail.trim(),
        tz_offset_minutes: outlet?.tz_offset_minutes ?? 330,
        day_cutoff_hhmm: dayCutoff.trim(),
        fy_start_month: fyStartMonth,
        tax_registration_type: outlet?.tax_registration_type ?? 'REGULAR',
        tax_enabled: taxEnabled,
        tax_pricing_mode: taxPricingMode,
        round_off_mode: roundOffMode,
        invoice_number_template: invoiceTemplate.trim(),
        session_ttl_hours: outlet?.session_ttl_hours ?? 12,
        kds_warning_min: outlet?.kds_warning_min ?? 10,
        kds_overdue_min: outlet?.kds_overdue_min ?? 20,
        default_credit_term_days: outlet?.default_credit_term_days ?? 15,
        block_overdue_credit: outlet?.block_overdue_credit ?? true,
      }),
    onSuccess: () => {
      invalidateAll();
      toast({ body: 'Outlet settings saved & mDNS refreshed' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Save failed' }),
  });

  const backupMutation = useMutation({
    mutationFn: () => rasavaApi.createBackup(serverUrl, session.token),
    onSuccess: (res) =>
      toast({ body: `SQLite backup created: ${res.backup_path ?? res.path ?? 'done'}` }),
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Backup failed' }),
  });

  const addTaxGroupMutation = useMutation({
    mutationFn: () => {
      const bps = Math.round((Number(tgRatePct) || 0) * 100);
      const components =
        tgRegime === 'GST'
          ? [
              {
                code: 'CGST',
                name: 'CGST',
                rate_bps: Math.floor(bps / 2),
                applies_interstate_only: false,
                applies_intrastate_only: true,
              },
              {
                code: 'SGST',
                name: 'SGST',
                rate_bps: bps - Math.floor(bps / 2),
                applies_interstate_only: false,
                applies_intrastate_only: true,
              },
            ]
          : [
              {
                code: tgRegime,
                name: tgRegime,
                rate_bps: bps,
                applies_interstate_only: false,
                applies_intrastate_only: false,
              },
            ];
      return rasavaApi.createTaxGroup(serverUrl, session.token, {
        name: tgName.trim(),
        tax_regime: tgRegime,
        components,
        is_default: false,
      });
    },
    onSuccess: () => {
      invalidateAll();
      setTgName('');
      toast({ body: 'Tax group added' });
    },
  });

  const addChargeMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createCharge(serverUrl, session.token, {
        code: chargeCode.trim().toUpperCase(),
        name: chargeName.trim(),
        calc_mode: 'FIXED',
        value_minor_or_bps: Math.round((Number(chargeValue) || 0) * minorScale),
        tax_group_id: null,
        applies_channels: (outlet?.channels ?? []).map((c) => c.code),
        is_default_enabled: false,
        is_active: true,
      }),
    onSuccess: () => {
      invalidateAll();
      setChargeCode('');
      setChargeName('');
      toast({ body: 'Charge added' });
    },
  });

  const addSectionMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createFloorSection(serverUrl, session.token, {
        name: secName.trim(),
        display_order: sections.length + 1,
      }),
    onSuccess: () => {
      invalidateAll();
      setSecName('');
      toast({ body: 'Floor section created' });
    },
  });

  const addTableMutation = useMutation({
    mutationFn: () => {
      const sec = sections.find((s) => s.id === (tblSectionId || sections[0]?.id));
      return rasavaApi.createTable(serverUrl, session.token, {
        section_id: sec?.id ?? null,
        zone_name: sec?.name ?? 'Main Dining',
        table_code: tblCode.trim(),
        capacity: tblCap,
      });
    },
    onSuccess: () => {
      invalidateAll();
      setTblCode('');
      toast({ body: 'Dining table created' });
    },
  });

  const addPrinterMutation = useMutation({
    mutationFn: () =>
      rasavaApi.createPrinter(serverUrl, session.token, {
        name: prName.trim(),
        transport: prTransport,
        ip_address: prTransport === 'TCP_9100' ? prIp.trim() : null,
        port: prTransport === 'TCP_9100' ? 9100 : null,
        os_printer_name: prTransport === 'OS_SYSTEM' ? prOsName.trim() : null,
        paper_spec: '80mm',
        print_profile_id: outlet?.print_profiles[0]?.id ?? null,
        stations: (outlet?.kitchen_stations ?? []).map((s) => s.code),
        fallback_printer_id: null,
        opens_cash_drawer: false,
        is_active: true,
      }),
    onSuccess: () => {
      invalidateAll();
      setPrName('');
      toast({ body: 'Printer saved' });
    },
  });

  const saveRoleMutation = useMutation({
    mutationFn: () => {
      const body = {
        name: roleName.trim(),
        description: roleDesc.trim(),
        permissions: rolePerms,
        max_discount_pct: roleMaxDisc,
        max_void_minor: Math.round(roleMaxVoid * minorScale),
      };
      if (editingRole) {
        return rasavaApi.updateRole(serverUrl, session.token, editingRole.id, body);
      }
      return rasavaApi.createRole(serverUrl, session.token, body);
    },
    onSuccess: () => {
      invalidateAll();
      setIsRoleOpen(false);
      toast({ body: editingRole ? 'Role updated' : 'Custom role created' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Save role failed' }),
  });

  const saveStaffMutation = useMutation({
    mutationFn: () => {
      if (editingStaff) {
        return rasavaApi.updateStaff(serverUrl, session.token, editingStaff.id, {
          name: stName.trim(),
          role_id: stRoleId,
          password: stPassword.trim() || null,
          pin: stPin.trim() || null,
          explicit_overrides: editingStaff.explicit_overrides,
          is_active: stActive,
        });
      }
      return rasavaApi.createStaff(serverUrl, session.token, {
        username: stUsername.trim(),
        name: stName.trim(),
        role_id: stRoleId,
        password: stPassword,
        pin: stPin.trim() || null,
        explicit_overrides: [],
      });
    },
    onSuccess: () => {
      invalidateAll();
      setIsStaffOpen(false);
      toast({ body: editingStaff ? 'Staff updated' : 'Staff created' });
    },
    onError: (err) => toast({ body: err instanceof Error ? err.message : 'Save staff failed' }),
  });

  const q = navQuery.trim().toLowerCase();
  const navGroups = [
    {
      label: 'Outlet & Operations',
      items: canSettings
        ? [
            { id: 'OUTLET' as const, label: 'Business & Localization' },
            { id: 'TAX' as const, label: 'Tax, Channels & Charges' },
            { id: 'FLOOR' as const, label: 'Floor & Dining Tables' },
            { id: 'PRINTERS' as const, label: 'Printers & Print Queue' },
          ]
        : [],
    },
    {
      label: 'Access Control',
      items: canStaff ? [{ id: 'RBAC' as const, label: 'Custom Roles & Staff' }] : [],
    },
  ];

  return (
    <>
      <Layout
        height="fill"
        defaultHasDividers
        start={
          <SideNav
            aria-label="Settings sections"
            style={{ flexShrink: 0, width: 240 }}
            topContent={
              <VStack gap={2} width="100%">
                <Heading level={4} weight="semibold">
                  Settings
                </Heading>
                <TextInput
                  label="Filter settings"
                  isLabelHidden
                  placeholder="Search settings..."
                  value={navQuery}
                  onChange={setNavQuery}
                  startIcon={Search}
                  hasClear
                  size="sm"
                  width="100%"
                />
              </VStack>
            }
          >
            <VStack gap={3} width="100%">
              {navGroups.map((grp) => {
                const items = grp.items.filter(
                  (it) => !q || it.label.toLowerCase().includes(q)
                );
                if (items.length === 0) return null;
                return (
                  <SideNavSection key={grp.label} title={grp.label}>
                    {items.map((it) => (
                      <SideNavItem
                        key={it.id}
                        label={it.label}
                        isSelected={activePanel === it.id}
                        endContent={
                          it.id === 'OUTLET' && isOutletDirty ? (
                            <StatusDot variant="warning" label="Unsaved changes" />
                          ) : undefined
                        }
                        onClick={() => setActivePanel(it.id)}
                      />
                    ))}
                  </SideNavSection>
                );
              })}
            </VStack>
          </SideNav>
        }
        content={
          <Layout
            height="fill"
            content={
              <LayoutContent padding={6} isScrollable>
                {activePanel === 'OUTLET' && outlet && (
                  <VStack gap={5} width="100%">
                    <HStack justify="between" vAlign="center" width="100%">
                      <VStack gap={0.5}>
                        <Heading level={4} weight="bold">
                          Business & Localization Profile
                        </Heading>
                        <Text type="supporting" color="secondary" size="sm">
                          Global currency, regional tax identifiers, business day cutoff, and invoice templates.
                        </Text>
                      </VStack>
                      <Button
                        label="Run SQLite Backup"
                        variant="secondary"
                        size="sm"
                        icon={<Icon icon={Database} size="sm" />}
                        isLoading={backupMutation.isPending}
                        onClick={() => backupMutation.mutate()}
                      />
                    </HStack>

                    <Card padding={4} width="100%">
                      <VStack gap={4} width="100%">
                        <Grid columns={{ minWidth: 200, max: 3, repeat: 'fit' }} gap={3} width="100%">
                          <TextInput label="Outlet Name" value={name} onChange={setName} width="100%" />
                          <TextInput label="Country Code" value={countryCode} onChange={setCountryCode} width="100%" />
                          <TextInput label="Region / State" value={regionCode} onChange={setRegionCode} width="100%" />
                          <TextInput label="Currency Code" value={currencyCode} onChange={setCurrencyCode} width="100%" />
                          <TextInput label="Currency Symbol" value={currencySymbol} onChange={setCurrencySymbol} width="100%" />
                          <NumberInput label="Minor Decimals" value={minorDecimals} min={0} max={4} onChange={(v) => setMinorDecimals(v ?? 2)} width="100%" />
                          <TextInput label="Tax ID (GSTIN / VAT)" value={taxId} onChange={setTaxId} width="100%" />
                          <TextInput label="License Label" value={licenseLabel} onChange={setLicenseLabel} width="100%" />
                          <TextInput label="License No." value={licenseNo} onChange={setLicenseNo} width="100%" />
                          <TextInput label="Day Cutoff (HH:MM)" value={dayCutoff} onChange={setDayCutoff} width="100%" />
                          <NumberInput label="FY Start Month (1-12)" value={fyStartMonth} min={1} max={12} onChange={(v) => setFyStartMonth(v ?? 1)} width="100%" />
                          <TextInput label="Invoice Number Template" value={invoiceTemplate} onChange={setInvoiceTemplate} width="100%" />
                          <Selector
                            label="Tax Pricing Mode"
                            options={[
                              { value: 'EXCLUSIVE', label: 'Exclusive' },
                              { value: 'INCLUSIVE', label: 'Inclusive' },
                            ]}
                            value={taxPricingMode}
                            onChange={(v) => setTaxPricingMode(v as TaxPricingMode)}
                            width="100%"
                          />
                          <Selector
                            label="Round-Off Mode"
                            options={[
                              { value: 'NEAREST_WHOLE', label: 'Nearest Whole' },
                              { value: 'NEAREST_HALF', label: 'Nearest 0.50' },
                              { value: 'NONE', label: 'None' },
                            ]}
                            value={roundOffMode}
                            onChange={(v) => setRoundOffMode(v as RoundOffMode)}
                            width="100%"
                          />
                        </Grid>
                        <Switch label="Tax Enabled Globally" value={taxEnabled} onChange={setTaxEnabled} />
                      </VStack>
                    </Card>
                  </VStack>
                )}

                {activePanel === 'TAX' && outlet && (
                  <VStack gap={4} width="100%">
                    <Card padding={4} width="100%">
                      <VStack gap={3} width="100%">
                        <Heading level={5} weight="bold">
                          Tax Groups ({outlet.tax_groups.length})
                        </Heading>
                        {outlet.tax_groups.map((tg) => (
                          <HStack key={tg.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              <strong>{tg.name}</strong> ({tg.tax_regime}) —{' '}
                              {tg.components.map((c) => `${c.name} ${(c.rate_bps / 100).toFixed(2)}%`).join(' + ')}
                            </Text>
                            <Button
                              label="Delete"
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon={Trash2} size="sm" />}
                              onClick={() => rasavaApi.deleteTaxGroup(serverUrl, session.token, tg.id).then(invalidateAll)}
                            />
                          </HStack>
                        ))}
                        <Divider />
                        <Grid columns={{ minWidth: 160, max: 4, repeat: 'fit' }} gap={2} align="end" width="100%">
                          <TextInput label="Group Name" placeholder="GST 12%" value={tgName} onChange={setTgName} width="100%" />
                          <TextInput label="Regime" placeholder="GST / VAT" value={tgRegime} onChange={setTgRegime} width="100%" />
                          <TextInput label="Total Rate %" placeholder="12" value={tgRatePct} onChange={setTgRatePct} width="100%" />
                          <Button label="Add Tax Group" variant="secondary" isDisabled={!tgName.trim()} onClick={() => addTaxGroupMutation.mutate()} />
                        </Grid>
                      </VStack>
                    </Card>

                    <Card padding={4} width="100%">
                      <VStack gap={3} width="100%">
                        <Heading level={5} weight="bold">
                          Order Channels & Additional Charges
                        </Heading>
                        {outlet.channels.map((ch) => (
                          <HStack key={ch.code} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              <strong>{ch.label}</strong> ({ch.code}) · Table:{ch.requires_table ? 'Yes' : 'No'} · Address:{ch.requires_address ? 'Yes' : 'No'}
                            </Text>
                            <Switch
                              label={ch.is_active ? 'Active' : 'Disabled'}
                              value={ch.is_active}
                              onChange={(active) =>
                                rasavaApi
                                  .updateChannel(serverUrl, session.token, ch.code, { ...ch, is_active: active })
                                  .then(invalidateAll)
                              }
                            />
                          </HStack>
                        ))}
                        <Divider />
                        {outlet.additional_charges.map((ac) => (
                          <HStack key={ac.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              {ac.name} ({ac.code}) · {ac.calc_mode} ·{' '}
                              {formatMinor(ac.value_minor_or_bps, outlet.currency_symbol, outlet.minor_unit_decimals)}
                            </Text>
                            <Button
                              label="Remove"
                              variant="ghost"
                              size="sm"
                              onClick={() => rasavaApi.deleteCharge(serverUrl, session.token, ac.id).then(invalidateAll)}
                            />
                          </HStack>
                        ))}
                        <Grid columns={{ minWidth: 150, max: 4, repeat: 'fit' }} gap={2} align="end" width="100%">
                          <TextInput label="Charge Code" placeholder="PACK" value={chargeCode} onChange={setChargeCode} width="100%" />
                          <TextInput label="Charge Name" placeholder="Packing Fee" value={chargeName} onChange={setChargeName} width="100%" />
                          <TextInput label={`Amount (${outlet.currency_symbol})`} value={chargeValue} onChange={setChargeValue} width="100%" />
                          <Button label="Add Charge" variant="secondary" isDisabled={!chargeCode.trim() || !chargeName.trim()} onClick={() => addChargeMutation.mutate()} />
                        </Grid>
                      </VStack>
                    </Card>
                  </VStack>
                )}

                {activePanel === 'FLOOR' && (
                  <Grid columns={{ minWidth: 300, max: 2, repeat: 'fit' }} gap={4} width="100%">
                    <Card padding={4}>
                      <VStack gap={3} width="100%">
                        <Heading level={5} weight="bold">
                          Floor Sections ({sections.length})
                        </Heading>
                        {sections.map((s) => (
                          <HStack key={s.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              {s.name}
                            </Text>
                            <Button label="Delete" variant="ghost" size="sm" onClick={() => rasavaApi.deleteFloorSection(serverUrl, session.token, s.id).then(invalidateAll)} />
                          </HStack>
                        ))}
                        <Divider />
                        <HStack gap={2} vAlign="end" width="100%">
                          <TextInput label="New Section" placeholder="Rooftop" value={secName} onChange={setSecName} width="100%" />
                          <Button label="Add" variant="primary" isDisabled={!secName.trim()} onClick={() => addSectionMutation.mutate()} />
                        </HStack>
                      </VStack>
                    </Card>

                    <Card padding={4}>
                      <VStack gap={3} width="100%">
                        <Heading level={5} weight="bold">
                          Dining Tables ({tables.length})
                        </Heading>
                        {tables.map((t) => (
                          <HStack key={t.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              {t.table_code} ({t.zone_name}, {t.capacity} seats)
                            </Text>
                            <Button label="Delete" variant="ghost" size="sm" isDisabled={t.status !== 'VACANT'} onClick={() => rasavaApi.deleteTable(serverUrl, session.token, t.id).then(invalidateAll)} />
                          </HStack>
                        ))}
                        <Divider />
                        <Grid columns={{ minWidth: 140, max: 3, repeat: 'fit' }} gap={2} width="100%">
                          <Selector
                            label="Section"
                            options={sections.map((s) => ({ value: s.id, label: s.name }))}
                            value={tblSectionId || sections[0]?.id}
                            onChange={setTblSectionId}
                            width="100%"
                          />
                          <TextInput label="Table Code" placeholder="T12" value={tblCode} onChange={setTblCode} width="100%" />
                          <NumberInput label="Seats" value={tblCap} min={1} max={30} onChange={(v) => setTblCap(v ?? 4)} width="100%" />
                        </Grid>
                        <Button label="Add Table" variant="primary" isDisabled={!tblCode.trim()} onClick={() => addTableMutation.mutate()} />
                      </VStack>
                    </Card>
                  </Grid>
                )}

                {activePanel === 'PRINTERS' && outlet && (
                  <VStack gap={4} width="100%">
                    <Card padding={4} width="100%">
                      <VStack gap={3} width="100%">
                        <HStack justify="between" vAlign="center" width="100%">
                          <Heading level={5} weight="bold">
                            Configured Printers ({outlet.printers.length})
                          </Heading>
                          {window.rasavaElectron && (
                            <Button
                              label="Scan Windows OS Printers"
                              variant="secondary"
                              size="sm"
                              icon={<Icon icon={Printer} size="sm" />}
                              onClick={async () => {
                                const list = await window.rasavaElectron!.listOsPrinters();
                                setOsPrinters(list);
                                if (list[0] && !prOsName) setPrOsName(list[0].name);
                                toast({ body: `Found ${list.length} OS printers` });
                              }}
                            />
                          )}
                        </HStack>
                        {outlet.printers.map((p) => (
                          <HStack key={p.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              <strong>{p.name}</strong> ({p.transport}) — {p.os_printer_name || `${p.ip_address}:${p.port ?? 9100}`}
                            </Text>
                            <HStack gap={1.5}>
                              <Button
                                label="Test"
                                variant="secondary"
                                size="sm"
                                onClick={() =>
                                  rasavaApi.testPrint(serverUrl, session.token, p.id).then(() => {
                                    invalidateAll();
                                    toast({ body: 'Test print queued' });
                                  })
                                }
                              />
                              {window.rasavaElectron && p.transport === 'TCP_9100' && p.ip_address && (
                                <Button
                                  label="Kick Drawer"
                                  variant="ghost"
                                  size="sm"
                                  onClick={async () => {
                                    const b64 = btoa(String.fromCharCode(27, 112, 0, 25, 250));
                                    const res = await window.rasavaElectron!.sendRawEscPos({
                                      host: p.ip_address!,
                                      port: p.port ?? 9100,
                                      bytesBase64: b64,
                                    });
                                    toast({
                                      body: res.ok
                                        ? `Cash drawer kicked (${p.ip_address})`
                                        : `Drawer error: ${res.error}`,
                                    });
                                  }}
                                />
                              )}
                              <Button label="Delete" variant="ghost" size="sm" onClick={() => rasavaApi.deletePrinter(serverUrl, session.token, p.id).then(invalidateAll)} />
                            </HStack>
                          </HStack>
                        ))}
                        <Divider />
                        <Grid columns={{ minWidth: 180, max: 3, repeat: 'fit' }} gap={2} width="100%">
                          <TextInput label="Printer Name" placeholder="Cashier Thermal" value={prName} onChange={setPrName} width="100%" />
                          <Selector
                            label="Transport"
                            options={[
                              { value: 'OS_SYSTEM', label: 'OS Spooler' },
                              { value: 'TCP_9100', label: 'Network TCP 9100' },
                            ]}
                            value={prTransport}
                            onChange={(v) => setPrTransport(v as 'OS_SYSTEM' | 'TCP_9100')}
                            width="100%"
                          />
                          {prTransport === 'OS_SYSTEM' ? (
                            osPrinters.length > 0 ? (
                              <Selector
                                label="OS Printer"
                                options={osPrinters.map((op) => ({ value: op.name, label: op.displayName || op.name }))}
                                value={prOsName}
                                onChange={setPrOsName}
                                width="100%"
                              />
                            ) : (
                              <TextInput label="OS Printer Name" value={prOsName} onChange={setPrOsName} width="100%" />
                            )
                          ) : (
                            <TextInput label="Printer LAN IP" placeholder="192.168.1.200" value={prIp} onChange={setPrIp} width="100%" />
                          )}
                        </Grid>
                        <Button label="Add Printer" variant="primary" isDisabled={!prName.trim()} onClick={() => addPrinterMutation.mutate()} />
                      </VStack>
                    </Card>

                    <Card padding={4} width="100%">
                      <VStack gap={2} width="100%">
                        <Heading level={5} weight="bold">
                          Print Queue ({printJobs.length})
                        </Heading>
                        {printJobs.slice(0, 10).map((job) => (
                          <HStack key={job.id} justify="between" vAlign="center" width="100%">
                            <Text type="body" size="sm">
                              {job.job_kind} · {job.status} (attempts: {job.attempts})
                              {job.last_error ? ` · ${job.last_error}` : ''}
                            </Text>
                            <Button label="Retry" variant="ghost" size="sm" onClick={() => rasavaApi.retryPrintJob(serverUrl, session.token, job.id).then(invalidateAll)} />
                          </HStack>
                        ))}
                      </VStack>
                    </Card>
                  </VStack>
                )}

                {activePanel === 'RBAC' && canStaff && (
                  <Grid columns={{ minWidth: 320, max: 2, repeat: 'fit' }} gap={4} width="100%">
                    <Card padding={4}>
                      <VStack gap={3} width="100%">
                        <HStack justify="between" vAlign="center" width="100%">
                          <HStack gap={1.5} vAlign="center">
                            <Icon icon={Shield} size="sm" />
                            <Heading level={5} weight="bold">
                              Custom Roles ({roles.length})
                            </Heading>
                          </HStack>
                          <Button
                            label="New Role"
                            variant="primary"
                            size="sm"
                            icon={<Icon icon={Plus} size="sm" />}
                            onClick={() => {
                              setEditingRole(null);
                              setRoleName('');
                              setRoleDesc('');
                              setRolePerms(['pos.order']);
                              setRoleMaxDisc(10);
                              setRoleMaxVoid(500);
                              setIsRoleOpen(true);
                            }}
                          />
                        </HStack>
                        <List density="compact" hasDividers edge="flush">
                          {roles.map((r) => (
                            <ListItem
                              key={r.id}
                              itemKey={r.id}
                              label={
                                <HStack gap={1.5} vAlign="center">
                                  <Text type="body" size="sm" weight="bold">
                                    {r.name}
                                  </Text>
                                  {r.is_super_role && <Badge label="Owner" variant="success" />}
                                </HStack>
                              }
                              description={`${r.permissions.length} permissions · Max Disc ${r.max_discount_pct}%`}
                              endContent={
                                !r.is_super_role ? (
                                  <HStack gap={1}>
                                    <Button
                                      label="Edit"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => {
                                        setEditingRole(r);
                                        setRoleName(r.name);
                                        setRoleDesc(r.description);
                                        setRolePerms(r.permissions);
                                        setRoleMaxDisc(r.max_discount_pct);
                                        setRoleMaxVoid(r.max_void_minor / minorScale);
                                        setIsRoleOpen(true);
                                      }}
                                    />
                                    {!r.is_system && (
                                      <Button label="Delete" variant="ghost" size="sm" onClick={() => rasavaApi.deleteRole(serverUrl, session.token, r.id).then(invalidateAll)} />
                                    )}
                                  </HStack>
                                ) : undefined
                              }
                            />
                          ))}
                        </List>
                      </VStack>
                    </Card>

                    <Card padding={4}>
                      <VStack gap={3} width="100%">
                        <HStack justify="between" vAlign="center" width="100%">
                          <Heading level={5} weight="bold">
                            Staff Accounts ({staffList.length})
                          </Heading>
                          <Button
                            label="Add Staff"
                            variant="primary"
                            size="sm"
                            icon={<Icon icon={Plus} size="sm" />}
                            onClick={() => {
                              setEditingStaff(null);
                              setStUsername('');
                              setStName('');
                              setStRoleId(roles[0]?.id ?? '');
                              setStPassword('');
                              setStPin('');
                              setStActive(true);
                              setIsStaffOpen(true);
                            }}
                          />
                        </HStack>
                        <List density="compact" hasDividers edge="flush">
                          {staffList.map((st) => (
                            <ListItem
                              key={st.id}
                              itemKey={st.id}
                              label={
                                <HStack gap={1.5} vAlign="center">
                                  <Text type="body" size="sm" weight="bold">
                                    {st.name} (@{st.username})
                                  </Text>
                                  <Badge label={st.role_name} variant="info" />
                                  {!st.is_active && <Badge label="Inactive" variant="error" />}
                                </HStack>
                              }
                              description={`PIN: ${st.has_pin ? 'Configured' : 'None'}`}
                              endContent={
                                <Button
                                  label="Edit"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setEditingStaff(st);
                                    setStUsername(st.username);
                                    setStName(st.name);
                                    setStRoleId(st.role_id);
                                    setStPassword('');
                                    setStPin('');
                                    setStActive(st.is_active);
                                    setIsStaffOpen(true);
                                  }}
                                />
                              }
                            />
                          ))}
                        </List>
                      </VStack>
                    </Card>
                  </Grid>
                )}
              </LayoutContent>
            }
            footer={
              activePanel === 'OUTLET' && isOutletDirty ? (
                <LayoutFooter padding={3} hasDivider>
                  <HStack justify="between" vAlign="center" width="100%">
                    <HStack gap={2} vAlign="center">
                      <StatusDot variant="warning" label="Unsaved changes" />
                      <Text type="supporting" color="secondary" size="sm">
                        Unsaved changes
                      </Text>
                    </HStack>
                    <HStack gap={2}>
                      <Button label="Discard" variant="ghost" size="sm" onClick={resetOutletDraft} />
                      <Button
                        label="Save Changes"
                        variant="primary"
                        size="sm"
                        isLoading={saveOutletMutation.isPending}
                        onClick={() => saveOutletMutation.mutate()}
                      />
                    </HStack>
                  </HStack>
                </LayoutFooter>
              ) : undefined
            }
          />
        }
      />

      <FormDialog
        isOpen={isRoleOpen}
        onClose={() => setIsRoleOpen(false)}
        width={540}
        title={editingRole ? `Edit Role: ${editingRole.name}` : 'Create Custom Role'}
        submitLabel="Save Role"
        isSubmitDisabled={!roleName.trim()}
        isSubmitting={saveRoleMutation.isPending}
        onSubmit={() => saveRoleMutation.mutate()}
      >
        <TextInput label="Role Name" value={roleName} onChange={setRoleName} width="100%" />
        <TextInput label="Description" value={roleDesc} onChange={setRoleDesc} width="100%" />
        <Grid columns={{ minWidth: 160, max: 2, repeat: 'fit' }} gap={3} width="100%">
          <NumberInput label="Max Discount %" value={roleMaxDisc} min={0} max={100} onChange={(v) => setRoleMaxDisc(v ?? 0)} width="100%" />
          <NumberInput label={`Max Void (${outlet?.currency_symbol ?? ''})`} value={roleMaxVoid} min={0} onChange={(v) => setRoleMaxVoid(v ?? 0)} width="100%" />
        </Grid>
        <Divider />
        <Text type="body" size="sm" weight="semibold">
          Permissions
        </Text>
        <Grid columns={{ minWidth: 200, max: 2, repeat: 'fit' }} gap={2} width="100%">
          {permissions.map((p) => (
            <CheckboxInput
              key={p.code}
              label={`${p.label} (${p.code})`}
              value={rolePerms.includes(p.code)}
              onChange={(checked) =>
                setRolePerms((prev) => (checked ? [...prev, p.code] : prev.filter((x) => x !== p.code)))
              }
            />
          ))}
        </Grid>
      </FormDialog>

      <FormDialog
        isOpen={isStaffOpen}
        onClose={() => setIsStaffOpen(false)}
        title={editingStaff ? `Edit ${editingStaff.name}` : 'Add Staff Account'}
        submitLabel="Save Staff"
        isSubmitDisabled={!stName.trim() || (!editingStaff && (!stUsername.trim() || !stPassword))}
        isSubmitting={saveStaffMutation.isPending}
        onSubmit={() => saveStaffMutation.mutate()}
      >
        {!editingStaff && <TextInput label="Username" value={stUsername} onChange={setStUsername} width="100%" />}
        <TextInput label="Display Name" value={stName} onChange={setStName} width="100%" />
        <Selector
          label="Role"
          options={roles.map((r) => ({ value: r.id, label: r.name }))}
          value={stRoleId}
          onChange={setStRoleId}
          width="100%"
        />
        <TextInput label={editingStaff ? 'New Password (optional)' : 'Password'} type="password" value={stPassword} onChange={setStPassword} width="100%" />
        <TextInput label={editingStaff ? 'New PIN (optional)' : 'Terminal Quick PIN (optional)'} type="password" value={stPin} onChange={setStPin} width="100%" />
        {editingStaff && <Switch label="Account Active" value={stActive} onChange={setStActive} />}
      </FormDialog>
    </>
  );
}
