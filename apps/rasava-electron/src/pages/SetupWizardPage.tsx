import { useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ScrollableArea } from '@astryxdesign/core/ScrollableArea';
import { Selector } from '@astryxdesign/core/Selector';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { ArrowLeft } from 'lucide-react';
import { RasavaLogo } from '@/icons';
import { rasavaApi } from '@/lib/api';
import type { InitializeOutletRequest, LoginResponse, TerminalConfig } from '@/lib/types';

const pageStyle: CSSProperties = {
  minHeight: '100vh',
  backgroundImage: "url('./Rasava_Login_Bg.png')",
  backgroundSize: 'cover',
  backgroundPosition: 'center',
  backgroundRepeat: 'no-repeat',
};

type RegionPresetId = 'IN_GST' | 'AE_VAT' | 'GB_VAT' | 'US_SALES' | 'GLOBAL_NONE';

interface RegionPreset {
  label: string;
  countryCode: string;
  regionCode: string;
  currencyCode: string;
  currencySymbol: string;
  locale: string;
  fyStartMonth: number;
  taxEnabled: boolean;
  taxRegistrationType: string;
  taxPricingMode: 'EXCLUSIVE' | 'INCLUSIVE';
  licenseLabel: string;
  taxGroups: InitializeOutletRequest['tax_groups'];
}

const REGION_PRESETS: Record<RegionPresetId, RegionPreset> = {
  IN_GST: {
    label: 'India · GST 5% (CGST + SGST)',
    countryCode: 'IN',
    regionCode: '27',
    currencyCode: 'INR',
    currencySymbol: '₹',
    locale: 'en-IN',
    fyStartMonth: 4,
    taxEnabled: true,
    taxRegistrationType: 'REGULAR',
    taxPricingMode: 'EXCLUSIVE',
    licenseLabel: 'FSSAI',
    taxGroups: [
      {
        name: 'GST 5%',
        tax_regime: 'GST',
        is_default: true,
        components: [
          {
            code: 'CGST',
            name: 'Central GST',
            rate_bps: 250,
            applies_interstate_only: false,
            applies_intrastate_only: true,
          },
          {
            code: 'SGST',
            name: 'State GST',
            rate_bps: 250,
            applies_interstate_only: false,
            applies_intrastate_only: true,
          },
          {
            code: 'IGST',
            name: 'Integrated GST',
            rate_bps: 500,
            applies_interstate_only: true,
            applies_intrastate_only: false,
          },
        ],
      },
    ],
  },
  AE_VAT: {
    label: 'UAE · VAT 5% (Inclusive)',
    countryCode: 'AE',
    regionCode: 'DXB',
    currencyCode: 'AED',
    currencySymbol: 'AED',
    locale: 'en-AE',
    fyStartMonth: 1,
    taxEnabled: true,
    taxRegistrationType: 'VAT',
    taxPricingMode: 'INCLUSIVE',
    licenseLabel: 'Trade License',
    taxGroups: [
      {
        name: 'UAE VAT 5%',
        tax_regime: 'VAT',
        is_default: true,
        components: [
          {
            code: 'VAT',
            name: 'Value Added Tax',
            rate_bps: 500,
            applies_interstate_only: false,
            applies_intrastate_only: false,
          },
        ],
      },
    ],
  },
  GB_VAT: {
    label: 'UK / Europe · VAT 20% (Inclusive)',
    countryCode: 'GB',
    regionCode: 'LON',
    currencyCode: 'GBP',
    currencySymbol: '£',
    locale: 'en-GB',
    fyStartMonth: 4,
    taxEnabled: true,
    taxRegistrationType: 'VAT',
    taxPricingMode: 'INCLUSIVE',
    licenseLabel: 'Food Hygiene Ref',
    taxGroups: [
      {
        name: 'Standard VAT 20%',
        tax_regime: 'VAT',
        is_default: true,
        components: [
          {
            code: 'VAT',
            name: 'VAT',
            rate_bps: 2000,
            applies_interstate_only: false,
            applies_intrastate_only: false,
          },
        ],
      },
    ],
  },
  US_SALES: {
    label: 'United States · Sales Tax 8% (Exclusive)',
    countryCode: 'US',
    regionCode: 'CA',
    currencyCode: 'USD',
    currencySymbol: '$',
    locale: 'en-US',
    fyStartMonth: 1,
    taxEnabled: true,
    taxRegistrationType: 'SALES_TAX',
    taxPricingMode: 'EXCLUSIVE',
    licenseLabel: 'Health Permit',
    taxGroups: [
      {
        name: 'Sales Tax 8%',
        tax_regime: 'SALES_TAX',
        is_default: true,
        components: [
          {
            code: 'SALES_TAX',
            name: 'Sales Tax',
            rate_bps: 800,
            applies_interstate_only: false,
            applies_intrastate_only: false,
          },
        ],
      },
    ],
  },
  GLOBAL_NONE: {
    label: 'Global · Zero Tax / Bill of Supply',
    countryCode: 'IN',
    regionCode: '00',
    currencyCode: 'USD',
    currencySymbol: '$',
    locale: 'en-US',
    fyStartMonth: 1,
    taxEnabled: false,
    taxRegistrationType: 'UNREGISTERED',
    taxPricingMode: 'EXCLUSIVE',
    licenseLabel: 'License',
    taxGroups: [],
  },
};

export interface SetupWizardPageProps {
  config: TerminalConfig;
  onBack: () => void;
  onInitialized: (session: LoginResponse) => void;
}

export function SetupWizardPage({
  config,
  onBack,
  onInitialized,
}: SetupWizardPageProps) {
  const [presetId, setPresetId] = useState<RegionPresetId>('IN_GST');
  const [outletName, setOutletName] = useState('Rasava Kitchen');
  const [outletCode, setOutletCode] = useState('N01');
  const [hubCode, setHubCode] = useState('HUB-N01-MAIN');
  const [countryCode, setCountryCode] = useState('IN');
  const [regionCode, setRegionCode] = useState('27');
  const [currencyCode, setCurrencyCode] = useState('INR');
  const [currencySymbol, setCurrencySymbol] = useState('₹');
  const [taxId, setTaxId] = useState('');
  const [licenseNo, setLicenseNo] = useState('');
  const [ownerName, setOwnerName] = useState('Outlet Owner');
  const [ownerUsername, setOwnerUsername] = useState('owner');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [ownerPin, setOwnerPin] = useState('1234');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activePreset = REGION_PRESETS[presetId];

  const handleSelectPreset = (nextId: string) => {
    const id = nextId as RegionPresetId;
    const preset = REGION_PRESETS[id];
    if (!preset) return;
    setPresetId(id);
    setCountryCode(preset.countryCode);
    setRegionCode(preset.regionCode);
    setCurrencyCode(preset.currencyCode);
    setCurrencySymbol(preset.currencySymbol);
  };

  const setupMutation = useMutation({
    mutationFn: async () => {
      const detectedTzOffset = -new Date().getTimezoneOffset();
      const detectedLocale =
        typeof navigator !== 'undefined' && navigator.language
          ? navigator.language
          : activePreset.locale;

      await rasavaApi.initializeOutlet(config.serverUrl, {
        outlet_code: outletCode.trim().toUpperCase(),
        name: outletName.trim(),
        region_code: regionCode.trim(),
        country_code: countryCode.trim().toUpperCase(),
        currency_code: currencyCode.trim().toUpperCase(),
        currency_symbol: currencySymbol.trim(),
        minor_unit_decimals: 2,
        locale: detectedLocale,
        license_label: activePreset.licenseLabel,
        license_no: licenseNo.trim(),
        tax_id: taxId.trim(),
        grievance_email: '',
        hub_code: hubCode.trim(),
        device_code: '1',
        tz_offset_minutes: detectedTzOffset,
        day_cutoff_hhmm: '04:00',
        fy_start_month: activePreset.fyStartMonth,
        tax_registration_type: activePreset.taxRegistrationType,
        tax_enabled: activePreset.taxEnabled,
        tax_pricing_mode: activePreset.taxPricingMode,
        round_off_mode: 'NEAREST_WHOLE',
        invoice_number_template: '{FY}{OUTLET}{DOC}{DEV}/{SEQ6}',
        session_ttl_hours: 14,
        kds_warning_min: 10,
        kds_overdue_min: 20,
        default_credit_term_days: 7,
        block_overdue_credit: true,
        owner: {
          username: ownerUsername.trim(),
          name: ownerName.trim(),
          password: ownerPassword,
          pin: ownerPin.trim() || null,
        },
        tax_groups: activePreset.taxGroups,
        channels: [
          {
            code: 'DINE_IN',
            label: 'Dine-In',
            requires_table: true,
            requires_address: false,
            requires_phone: false,
            is_active: true,
            display_order: 1,
          },
          {
            code: 'TAKEAWAY',
            label: 'Takeaway',
            requires_table: false,
            requires_address: false,
            requires_phone: false,
            is_active: true,
            display_order: 2,
          },
          {
            code: 'DELIVERY',
            label: 'Delivery',
            requires_table: false,
            requires_address: true,
            requires_phone: true,
            is_active: true,
            display_order: 3,
          },
        ],
        payment_methods: [
          {
            code: 'CASH',
            name: 'Cash',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 1,
          },
          {
            code: 'UPI_STATIC_REF',
            name: 'UPI QR / Ref',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 2,
          },
          {
            code: 'CARD_EDC',
            name: 'Card / EDC',
            is_credit: false,
            requires_reference: false,
            requires_customer: false,
            is_active: true,
            display_order: 3,
          },
          {
            code: 'KHATA',
            name: 'Credit / Account',
            is_credit: true,
            requires_reference: false,
            requires_customer: true,
            is_active: true,
            display_order: 4,
          },
        ],
        kitchen_stations: [
          { code: 'MAIN', name: 'Main Kitchen', display_order: 1, is_active: true },
          { code: 'TANDOOR', name: 'Tandoor', display_order: 2, is_active: true },
          { code: 'BAR', name: 'Bar & Beverages', display_order: 3, is_active: true },
        ],
        cancellation_reasons: [
          { reason: 'Guest changed mind', display_order: 1, is_active: true },
          { reason: 'Wrong item punched', display_order: 2, is_active: true },
          { reason: 'Kitchen out of stock', display_order: 3, is_active: true },
        ],
        print_profiles: [
          {
            target: 'BILL',
            receipt_layout: 'standard',
            paper_width_mm: 80,
            paper_chars_per_line: 42,
            header_text: outletName.trim().toUpperCase(),
            footer_text: 'Thank you for dining with us!',
            show_tax_breakdown: true,
            show_customer_details: true,
            show_kot_item_prices: false,
            auto_print: true,
            copies: 1,
          },
        ],
      });

      return rasavaApi.login(config.serverUrl, {
        username: ownerUsername.trim(),
        password: ownerPassword,
        device_id: config.deviceId,
      });
    },
    onSuccess: (session) => onInitialized(session),
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : 'Initialization failed');
    },
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!outletName.trim() || !ownerUsername.trim() || !ownerPassword) {
      setErrorMsg('Outlet name, owner username, and password are required.');
      return;
    }
    setupMutation.mutate();
  };

  return (
    <Center axis="both" padding={6} style={pageStyle}>
      <Card padding={6} width="100%" maxWidth={900} elevation="low">
        <ScrollableArea label="Outlet setup form" style={{ maxHeight: 'calc(100vh - 64px)' }}>
          <form onSubmit={handleSubmit} style={{ width: '100%' }}>
            <VStack gap={5} width="100%">
              <HStack justify="between" vAlign="center" width="100%">
                <HStack gap={2} vAlign="center">
                  <Icon icon={RasavaLogo} color="accent" />
                  <VStack gap={0.5}>
                    <Heading level={4} weight="bold">
                      Initialize Rasava Outlet
                    </Heading>
                    <Text type="supporting" color="secondary">
                      Server: {config.serverUrl}
                    </Text>
                  </VStack>
                </HStack>
                <Button
                  label="Back"
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={ArrowLeft} size="sm" />}
                  onClick={onBack}
                />
              </HStack>

              <Selector
                label="Region & Tax Preset"
                value={presetId}
                options={(Object.keys(REGION_PRESETS) as RegionPresetId[]).map((id) => ({
                  value: id,
                  label: REGION_PRESETS[id].label,
                }))}
                onChange={handleSelectPreset}
                width="100%"
              />

              <Grid columns={{ minWidth: 260, max: 2, repeat: 'fit' }} gap={6} width="100%">
                <FormLayout>
                  <TextInput
                    label="Outlet Name"
                    value={outletName}
                    onChange={setOutletName}
                    isRequired
                    width="100%"
                  />
                  <HStack gap={2} width="100%">
                    <TextInput
                      label="Outlet Code"
                      value={outletCode}
                      onChange={setOutletCode}
                      isRequired
                      width="100%"
                    />
                    <TextInput
                      label="mDNS Hub Code"
                      value={hubCode}
                      onChange={setHubCode}
                      isRequired
                      width="100%"
                    />
                  </HStack>
                  <HStack gap={2} width="100%">
                    <TextInput
                      label="Country Code"
                      placeholder="IN / US / AE"
                      value={countryCode}
                      onChange={(v) => setCountryCode(v.toUpperCase())}
                      width="100%"
                    />
                    <TextInput
                      label="Region / State Code"
                      placeholder="27 / CA / DXB"
                      value={regionCode}
                      onChange={setRegionCode}
                      width="100%"
                    />
                  </HStack>
                  <HStack gap={2} width="100%">
                    <TextInput
                      label="Currency Code"
                      placeholder="INR / USD"
                      value={currencyCode}
                      onChange={(v) => setCurrencyCode(v.toUpperCase())}
                      width="100%"
                    />
                    <TextInput
                      label="Currency Symbol"
                      placeholder="₹ / $"
                      value={currencySymbol}
                      onChange={setCurrencySymbol}
                      width="100%"
                    />
                  </HStack>
                  <TextInput
                    label="Tax Registration ID (optional)"
                    placeholder="GSTIN / VAT / EIN"
                    value={taxId}
                    onChange={setTaxId}
                    width="100%"
                  />
                </FormLayout>

                <FormLayout>
                  <TextInput
                    label="Owner Full Name"
                    value={ownerName}
                    onChange={setOwnerName}
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Owner Username"
                    value={ownerUsername}
                    onChange={setOwnerUsername}
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Owner Password"
                    type="password"
                    value={ownerPassword}
                    onChange={setOwnerPassword}
                    status={errorMsg ? { type: 'error', message: errorMsg } : undefined}
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Owner Quick PIN (4–6 digits)"
                    type="password"
                    value={ownerPin}
                    onChange={(v) => setOwnerPin(v.replace(/\D+/g, '').slice(0, 6))}
                    width="100%"
                  />
                  <TextInput
                    label={`${activePreset.licenseLabel} No (optional)`}
                    placeholder="Regulatory / permit number"
                    value={licenseNo}
                    onChange={setLicenseNo}
                    width="100%"
                  />
                </FormLayout>
              </Grid>

              <Button
                type="submit"
                label="Initialize & Sign In"
                variant="primary"
                size="lg"
                width="100%"
                isLoading={setupMutation.isPending}
              />
            </VStack>
          </form>
        </ScrollableArea>
      </Card>
    </Center>
  );
}
