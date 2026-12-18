package ir.alifaniani.hawklyx.util

import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalContext
import ir.alifaniani.hawklyx.data.local.HawklyxPreferences
import ir.alifaniani.hawklyx.widget.HawklyxWidgetCoordinator
import java.util.Locale

enum class AppLanguage(val code: String, val isRtl: Boolean) {
    ENGLISH("en", false),
    PERSIAN("fa", true);

    fun next(): AppLanguage = when (this) {
        ENGLISH -> PERSIAN
        PERSIAN -> ENGLISH
    }

    companion object {
        fun fromCode(code: String?): AppLanguage {
            if (code.isNullOrBlank()) return ENGLISH
            return if (code.trim().lowercase(Locale.US).startsWith("fa")) {
                PERSIAN
            } else {
                ENGLISH
            }
        }
    }
}

val LocalAppLanguage = staticCompositionLocalOf { AppLanguage.ENGLISH }
val LocalLocalizedResources = staticCompositionLocalOf<Resources?> { null }

/**
 * Centralized locale persistence and resource resolution for Compose and AppWidgets.
 * English remains the default for fresh installs and existing installs without a saved preference.
 * Never touches market-data preferences, caches, or WorkManager schedules.
 */
object HawklyxLocaleManager {

    const val LRM = "\u200E"
    const val LRI = "\u2066"
    const val PDI = "\u2069"

    fun isolateLtr(value: String): String = "$LRM$LRI$value$PDI$LRM"

    fun getSelectedLanguage(context: Context): AppLanguage {
        return AppLanguage.fromCode(HawklyxPreferences(context).getAppLanguage())
    }

    fun setSelectedLanguage(context: Context, language: AppLanguage) {
        val appContext = context.applicationContext
        HawklyxPreferences(appContext).saveAppLanguage(language.code)
        HawklyxWidgetCoordinator.notifyAllWidgets(appContext)
    }

    fun localizedContext(
        base: Context,
        language: AppLanguage = getSelectedLanguage(base)
    ): Context {
        val locale = Locale.forLanguageTag(language.code)
        val config = Configuration(base.resources.configuration)
        config.setLocale(locale)
        config.setLayoutDirection(locale)
        return base.createConfigurationContext(config)
    }

    fun getString(
        context: Context,
        @StringRes resId: Int,
        vararg formatArgs: Any,
        language: AppLanguage = getSelectedLanguage(context)
    ): String {
        val res = localizedContext(context, language).resources
        return if (formatArgs.isEmpty()) {
            res.getString(resId)
        } else {
            res.getString(resId, *formatArgs)
        }
    }
}

@Composable
@ReadOnlyComposable
fun appString(@StringRes id: Int): String {
    val resources = LocalLocalizedResources.current ?: LocalContext.current.resources
    return resources.getString(id)
}

@Composable
@ReadOnlyComposable
fun appString(@StringRes id: Int, vararg formatArgs: Any): String {
    val resources = LocalLocalizedResources.current ?: LocalContext.current.resources
    return resources.getString(id, *formatArgs)
}

