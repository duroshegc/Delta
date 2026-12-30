import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'app_colors.dart';

/// How the app looks on this device. It is not tied to an account.
@immutable
class Appearance {
  const Appearance({this.mode = ThemeMode.system, this.look = AppLook.solid});

  final ThemeMode mode;
  final AppLook look;

  Appearance copyWith({ThemeMode? mode, AppLook? look}) =>
      Appearance(mode: mode ?? this.mode, look: look ?? this.look);

  Brightness brightness(Brightness system) => switch (mode) {
        ThemeMode.system => system,
        ThemeMode.light => Brightness.light,
        ThemeMode.dark => Brightness.dark,
      };

  /// Frosted is saved as "glass", its name when it was the only glass look.
  static const _saved = {
    AppLook.solid: 'solid',
    AppLook.frosted: 'glass',
    AppLook.liquid: 'liquid',
  };

  String encode() => '${mode.name},${_saved[look]}';

  static Appearance decode(String? saved) {
    final [mode, ...rest] = (saved ?? '').split(',');
    return Appearance(
      mode: ThemeMode.values.asNameMap()[mode] ?? ThemeMode.system,
      look: AppLook.values.firstWhere(
        (look) => rest.contains(_saved[look]),
        orElse: () => AppLook.solid,
      ),
    );
  }
}

const _storage = FlutterSecureStorage();
const _key = 'delta.appearance';

/// Read before the first frame, so the app never opens in the wrong theme.
Future<Appearance> loadAppearance() async {
  try {
    return Appearance.decode(await _storage.read(key: _key).timeout(const Duration(seconds: 2)));
  } catch (_) {
    return const Appearance();
  }
}

final initialAppearanceProvider = Provider<Appearance>((ref) => const Appearance());

final appearanceProvider =
    NotifierProvider<AppearanceNotifier, Appearance>(AppearanceNotifier.new);

class AppearanceNotifier extends Notifier<Appearance> {
  @override
  Appearance build() => ref.watch(initialAppearanceProvider);

  void setMode(ThemeMode mode) => _change(state.copyWith(mode: mode));

  void setLook(AppLook look) => _change(state.copyWith(look: look));

  void _change(Appearance next) {
    state = next;
    _storage.write(key: _key, value: next.encode()).ignore();
  }
}
