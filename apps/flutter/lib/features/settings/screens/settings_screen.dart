import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/api/api_errors.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/appearance.dart';
import '../../auth/auth_provider.dart';
import '../settings_api.dart';

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  bool _showDistance = true;

  @override
  void initState() {
    super.initState();
    Future.microtask(() async {
      try {
        final prefs = await ref.read(settingsApiProvider).getPreferences();
        if (!mounted) return;
        setState(() {
          _showDistance = prefs.showDistance;
        });
      } catch (_) {}
    });
  }

  Future<void> _updatePref(
    Map<String, dynamic> patch,
    VoidCallback apply,
    VoidCallback revert,
  ) async {
    setState(apply);
    try {
      await ref.read(settingsApiProvider).updatePreferences(patch);
    } catch (err) {
      if (!mounted) return;
      setState(revert);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not update setting'))),
      );
    }
  }

  Future<void> _promptDeleteAccount() async {
    final passwordCtrl = TextEditingController();
    final password = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Confirm deletion'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Enter your password to permanently delete your account.'),
            const SizedBox(height: AppSpacing.md),
            TextField(
              controller: passwordCtrl,
              obscureText: true,
              decoration: const InputDecoration(
                hintText: 'Password',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancel')),
          TextButton(
            onPressed: () => Navigator.pop(ctx, passwordCtrl.text),
            child: Text('Delete', style: TextStyle(color: AppColors.danger)),
          ),
        ],
      ),
    );
    if (password == null || password.isEmpty) return;

    try {
      await ref.read(settingsApiProvider).deleteAccount(password);
      await ref.read(authProvider.notifier).logout();
    } catch (err) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(getApiErrorMessage(err, 'Could not delete account'))),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final appearance = ref.watch(appearanceProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _section('Appearance', [
              Padding(
                padding: const EdgeInsets.all(AppSpacing.lg),
                child: SizedBox(
                  width: double.infinity,
                  child: SegmentedButton<ThemeMode>(
                    showSelectedIcon: false,
                    segments: const [
                      ButtonSegment(value: ThemeMode.system, label: Text('System')),
                      ButtonSegment(value: ThemeMode.light, label: Text('Light')),
                      ButtonSegment(value: ThemeMode.dark, label: Text('Dark')),
                    ],
                    selected: {appearance.mode},
                    onSelectionChanged: (modes) =>
                        ref.read(appearanceProvider.notifier).setMode(modes.single),
                    style: SegmentedButton.styleFrom(
                      foregroundColor: AppColors.textPrimary,
                      selectedBackgroundColor: AppColors.primaryGlow,
                      selectedForegroundColor: AppColors.primaryDim,
                      side: BorderSide(color: AppColors.surface3),
                      textStyle: AppTypography.bodyMedium,
                      minimumSize: const Size.fromHeight(48),
                    ),
                  ),
                ),
              ),
              const Divider(height: 1),
              _toggle(
                'Glass',
                appearance.glass,
                ref.read(appearanceProvider.notifier).setGlass,
                hint: 'See-through panels over soft colour',
              ),
            ]),
            _section('Privacy', [
              _toggle('Show distance on profile', _showDistance, (v) {
                _updatePref(
                  {'privacy': {'showDistance': v}},
                  () => _showDistance = v,
                  () => _showDistance = !v,
                );
              }),
              _navRow('Blocked users', () => context.push('/profile/blocked')),
            ]),
            _section('Support', [
              _navRow('Community guidelines', () => context.push('/profile/guidelines')),
              _navRow('Help & support', () => _showInfo('Help', 'support@delta.app')),
              _navRow('Privacy policy', () => _showInfo('Privacy policy', 'delta.app/privacy')),
              _navRow('Terms of service', () => _showInfo('Terms', 'delta.app/terms')),
            ]),
            _section('Account', [
              _plainRow('Sign out', AppColors.textPrimary, () => ref.read(authProvider.notifier).logout()),
              _plainRow('Delete account', AppColors.danger, _promptDeleteAccount),
            ]),
            const SizedBox(height: AppSpacing.md),
            Center(
              child: Text('Delta v1.0.0', style: AppTypography.caption),
            ),
          ],
        ),
      ),
    );
  }

  void _showInfo(String title, String body) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
        ],
      ),
    );
  }

  Widget _section(String title, List<Widget> children) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.xl),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpacing.sm),
            child: Text(
              title,
              style: AppTypography.h3,
            ),
          ),
          Container(
            decoration: BoxDecoration(
              color: AppColors.surface,
              borderRadius: BorderRadius.circular(AppRadius.lg),
              border: AppShadows.edge,
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(children: children),
          ),
        ],
      ),
    );
  }

  Widget _toggle(String label, bool value, ValueChanged<bool> onChanged, {String? hint}) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 6),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(label, style: AppTypography.body),
                    if (hint != null) Text(hint, style: AppTypography.caption),
                  ],
                ),
              ),
              Switch(
                value: value,
                onChanged: onChanged,
                activeThumbColor: AppColors.white,
                activeTrackColor: AppColors.primary,
                inactiveThumbColor: AppColors.textSecondary,
                inactiveTrackColor: AppColors.surface2,
              ),
            ],
          ),
        ),
        const Divider(height: 1),
      ],
    );
  }

  Widget _navRow(String label, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 14),
            child: Row(
              children: [
                Expanded(child: Text(label, style: AppTypography.body)),
                Icon(Icons.chevron_right, color: AppColors.textMuted),
              ],
            ),
          ),
          const Divider(height: 1),
        ],
      ),
    );
  }

  Widget _plainRow(String label, Color color, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg, vertical: 14),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    label,
                    style: AppTypography.body.copyWith(color: color),
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
        ],
      ),
    );
  }
}
